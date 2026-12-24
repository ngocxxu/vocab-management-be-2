import { type EmbeddingModelSpec, embeddingSpecId } from '@/domains/ai/constants';
import { EmbeddingProvider } from '@/domains/ai/providers/embedding.provider';
import { EmbeddingModelStateService } from '@/domains/ai/services/embedding-model-state.service';
import { LanguageFolderRepository } from '@/domains/catalog/language-folder/repositories';
import { SubjectService } from '@/domains/catalog/subject/services/subject.service';
import { normalizeSubjectName } from '@/domains/catalog/subject/utils';
import type { ApiKeyWithFolder } from '@/domains/identity/api-key/repositories';
import type { VocabTranslationJobData } from '@/queues/interfaces/job-payloads';
import { VocabTranslationProducer } from '@/queues/producers/vocab-translation.producer';
import { PaginationDto } from '@/shared/dto/pagination.dto';
import { LoggerService } from '@/shared/services/logger.service';
import { RedisService } from '@/shared/services/redis.service';
import type { AppLocale } from '@/shared/utils/locale.util';
import { getOrderBy, getPagination } from '@/shared/utils/pagination.util';
import { RedisPrefix } from '@/shared/utils/redis-key.util';
import { Injectable } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { createHash } from 'node:crypto';
import { LanguageFolderNotFoundException } from '../../catalog/language-folder/exceptions';
import { PlanQuotaService } from '../../catalog/plan/services/plan-quota.service';
import {
    BulkDeleteInput,
    BulkGetInput,
    CsvImportErrorDto,
    CsvImportQueryDto,
    CsvImportResponseDto,
    CsvRowDto,
    VocabConflictBySubjectQuery,
    VocabDto,
    VocabInput,
    VocabSearchGroupDto,
} from '../dto';
import { BulkUpdateInput } from '../dto/bulk-update.input';
import { SubjectRefInput } from '../dto/subject-ref.input';
import { VocabQueryParamsInput } from '../dto/vocab-query-params.input';
import { VocabTrainerConflictDto } from '../dto/vocab-trainer-conflict.dto';
import { VocabUpdateInput } from '../dto/vocab-update.input';
import { type TVocabInUse, VocabBadRequestException, VocabFolderLanguageMismatchException, VocabInUseException, VocabNotFoundException } from '../exceptions';
import { ResolvedTextTargetInput, ResolvedVocabInput, VocabMapper, VocabRelatedWordMapper } from '../mappers';
import { CsvImportExistingVocab, VocabRelatedWordRepository, VocabRepository } from '../repositories';
import { assertLinkedVocabsSharePair, type LanguagePair, type NormalizedRelatedWordInput, normalizeAndValidateRelatedWords } from '../utils';
import { assertCsvRowData, CsvParserUtil, CsvRowData } from '../utils/csv-parser.util';
import { QdrantService } from './qdrant.service';

/** Deleted-but-still-indexed hits get filtered out, so ask for more than needed. */
const SEMANTIC_OVERFETCH_FACTOR = 2;

/** Bounded so the vector cache cannot crowd out the app's real Redis entries. */
const QUERY_VECTOR_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

/** opossum tags open-circuit rejections with this code (see circuit.js buildError). */
function isCircuitOpen(error: unknown): boolean {
    return error instanceof Error && (error as NodeJS.ErrnoException).code === 'EOPENBREAKER';
}

/** A word of the user and the trainers that still hold it. `trainers` is empty when the word is free. */
export type VocabTrainerConflict = VocabTrainerConflictDto;

/** A vocab row that is saved, plus what is still needed after the save (the translation job, if any). */
type PersistedVocab = { vocab: Awaited<ReturnType<VocabRepository['create']>> } & Pick<ReturnType<VocabMapper['prepareCreate']>, 'shouldQueueTranslation' | 'queuePayload'>;

@Injectable()
export class VocabService {
    private readonly vocabMapper = new VocabMapper();
    private readonly vocabRelatedWordMapper = new VocabRelatedWordMapper();

    public constructor(
        private readonly vocabRepository: VocabRepository,
        private readonly subjectService: SubjectService,
        private readonly logger: LoggerService,
        private readonly planQuotaService: PlanQuotaService,
        private readonly vocabTranslationProducer: VocabTranslationProducer,
        private readonly vocabRelatedWordRepository: VocabRelatedWordRepository,
        private readonly embeddingProvider: EmbeddingProvider,
        private readonly qdrantService: QdrantService,
        private readonly redisService: RedisService,
        private readonly languageFolderRepository: LanguageFolderRepository,
        private readonly embeddingModels: EmbeddingModelStateService,
    ) {}

    /**
     * Cross-language semantic search — complements find()'s substring match,
     * which can never surface e.g. "cat" for a query of "con mèo".
     *
     * task_type MUST be RETRIEVAL_QUERY here, not the RETRIEVAL_DOCUMENT the
     * worker uses. Using one value for both degrades ranking with no error.
     *
     * Degrades rather than fails: if either circuit breaker is open, this falls
     * back to the substring search so the user still gets results, losing only
     * cross-language matching.
     */
    public async searchSemantic(query: string, userId: string, limit: number, languageFolderId?: string): Promise<VocabDto[]> {
        try {
            const { serving } = await this.embeddingModels.getState();
            const queryVector = await this.getQueryVector(query, serving);

            // Over-fetch: hits whose vocab has since been deleted are filtered out
            // below, and asking for exactly `limit` would silently return fewer.
            const hits = await this.qdrantService.search(serving, queryVector, userId, limit * SEMANTIC_OVERFETCH_FACTOR, languageFolderId);

            if (hits.length === 0) {
                return [];
            }

            const vocabs = await this.vocabRepository.findByIds(
                hits.map((hit) => hit.vocabId),
                userId,
            );
            const vocabById = new Map(vocabs.map((vocab) => [vocab.id, vocab]));

            // Reorder to Qdrant's ranking, dropping vocabs deleted since indexing
            // (the worker's prune phase removes those points on its next tick).
            const ordered = hits.map((hit) => vocabById.get(hit.vocabId)).filter((vocab): vocab is NonNullable<typeof vocab> => vocab !== undefined);

            return this.vocabMapper.toResponseList(ordered.slice(0, limit));
        } catch (error) {
            if (!isCircuitOpen(error)) {
                throw error;
            }
            this.logger.warn(`Semantic search unavailable, falling back to substring search: ${error instanceof Error ? error.message : String(error)}`);
            return this.fallbackSubstringSearch(query, userId, limit, languageFolderId);
        }
    }

    /**
     * Cross-folder semantic search, bucketed per language folder.
     *
     * Same two-stage shape as {@link searchSemantic} — Qdrant ranks, Postgres
     * hydrates — but every folder gets its own slice so one folder cannot take
     * every slot (see QdrantService.searchGrouped for why that happens).
     *
     * All folders' ids are hydrated in ONE findByIds call, not one per group.
     */
    public async searchSemanticGrouped(query: string, userId: string, groupCount: number, groupSize: number): Promise<VocabSearchGroupDto[]> {
        try {
            const { serving } = await this.embeddingModels.getState();
            const queryVector = await this.getQueryVector(query, serving);
            const groups = await this.qdrantService.searchGrouped(serving, queryVector, userId, groupCount, groupSize);

            if (groups.length === 0) {
                return [];
            }

            const [vocabs, folders] = await Promise.all([
                this.vocabRepository.findByIds(
                    groups.flatMap((group) => group.hits.map((hit) => hit.vocabId)),
                    userId,
                ),
                // One batch call for every folder name, not one per group —
                // same reasoning as the findByIds call above.
                this.languageFolderRepository.findNamesByIds(
                    groups.map((group) => group.languageFolderId),
                    userId,
                ),
            ]);
            const vocabById = new Map(vocabs.map((vocab) => [vocab.id, vocab]));
            const folderNameById = new Map(folders.map((folder) => [folder.id, folder.name]));

            return groups.flatMap((group) => {
                // Drop vocabs deleted since indexing, same as searchSemantic. A group
                // can empty out entirely, in which case it should not be rendered.
                const ordered = group.hits.map((hit) => vocabById.get(hit.vocabId)).filter((vocab): vocab is NonNullable<typeof vocab> => vocab !== undefined);

                return ordered.length > 0
                    ? [new VocabSearchGroupDto(group.languageFolderId, folderNameById.get(group.languageFolderId) ?? null, this.vocabMapper.toResponseList(ordered))]
                    : [];
            });
        } catch (error) {
            if (!isCircuitOpen(error)) {
                throw error;
            }
            this.logger.warn(`Grouped semantic search unavailable, falling back to substring search: ${error instanceof Error ? error.message : String(error)}`);
            return this.fallbackGroupedSubstringSearch(query, userId, groupCount * groupSize);
        }
    }

    /**
     * Find all vocabularies in the database (paginated)
     * @returns Promise<PaginationDto<VocabDto>> Paginated vocabulary DTOs
     * @throws PrismaError when database operation fails
     */
    public async find(query: VocabQueryParamsInput, userId: string): Promise<PaginationDto<VocabDto>> {
        const { page, pageSize, skip, take } = getPagination({
            page: query.page,
            pageSize: query.pageSize,
            defaultPage: PaginationDto.DEFAULT_PAGE,
            defaultPageSize: PaginationDto.DEFAULT_PAGE_SIZE,
        });

        const { totalItems, vocabs } = await this.vocabRepository.findWithPagination(query, userId, skip, take);

        if (!vocabs || !Array.isArray(vocabs)) {
            throw new VocabBadRequestException('Invalid vocabs data returned from repository');
        }

        const items = await this.buildResponseList(vocabs);

        return this.vocabMapper.toPaginated(items, totalItems, page, pageSize);
    }

    /**
     * Find random vocabularies
     * @param count - The number of vocabularies to find
     * @param userId - Optional user ID to filter by
     * @param filters - Optional language folder id and language codes to filter by
     * @returns Promise<VocabDto[]> The random vocabularies DTOs
     */
    public async findRandom(count: number, userId: string, filters?: { languageFolderId?: string; sourceLanguageCode?: string; targetLanguageCode?: string }): Promise<VocabDto[]> {
        const { languageFolderId, sourceLanguageCode, targetLanguageCode } = filters ?? {};

        if (languageFolderId) {
            const folder = await this.vocabRepository.findLanguageFolderById(languageFolderId, userId);
            if (!folder) {
                throw new LanguageFolderNotFoundException(languageFolderId);
            }
        }

        const vocabs = await this.vocabRepository.findRandom(count, userId, languageFolderId, sourceLanguageCode, targetLanguageCode);

        return this.buildResponseList(vocabs);
    }

    /**
     * Find a single vocabulary by ID
     * @param id - The vocabulary ID to search for
     * @param userId - Optional user ID to filter by
     * @returns Promise<VocabDto> The vocabulary DTO
     * @throws NotFoundException when vocabulary is not found
     * @throws PrismaError when database operation fails
     */
    public async findOne(id: string, userId?: string): Promise<VocabDto> {
        const vocab = await this.vocabRepository.findById(id, userId);

        if (!vocab) {
            throw new VocabNotFoundException(id);
        }

        return this.buildResponse(vocab);
    }

    /**
     * Find multiple vocabularies by IDs
     * @param input - Bulk get input containing vocabulary IDs
     * @param userId - User ID to scope results
     * @returns Promise<VocabDto[]> Found vocabulary DTOs in request order; missing IDs are omitted
     */
    public async findByIds(input: BulkGetInput, userId: string): Promise<VocabDto[]> {
        const uniqueIds = [...new Set(input.ids)];
        const vocabs = await this.vocabRepository.findByIds(uniqueIds, userId);
        const vocabById = new Map(vocabs.map((vocab) => [vocab.id, vocab]));
        const orderedVocabs = uniqueIds.map((id) => vocabById.get(id)).filter((vocab): vocab is (typeof vocabs)[number] => vocab !== undefined);

        return this.buildResponseList(orderedVocabs);
    }

    /**
     * Create a new vocabulary record with text targets and vocabExamples
     * @param createVocabData - The vocabulary input data
     * @returns Promise<VocabDto> The created vocabulary DTO
     * @throws Error when validation fails
     * @throws PrismaError when database operation fails
     */
    public async create(createVocabData: VocabInput, userId: string, role?: UserRole, locale?: AppLocale): Promise<VocabDto> {
        if (role !== undefined) {
            await this.planQuotaService.assertCreationQuota(userId, role, 'vocab');
        }

        let persisted: PersistedVocab;
        try {
            persisted = await this.persistNewVocab(createVocabData, userId, role);
        } catch (error: unknown) {
            // The daily slot was taken above. A refused write gives it back, so a failed word does not use up the day.
            if (role !== undefined) {
                await this.planQuotaService.releaseVocabDailySlot(userId, role).catch((releaseError: unknown) => {
                    this.logger.warn(`Could not give back the daily vocab slot: ${this.getErrorMessage(releaseError)}`);
                });
            }
            throw error;
        }

        const { vocab, shouldQueueTranslation, queuePayload } = persisted;

        if (shouldQueueTranslation && queuePayload) {
            await this.vocabTranslationProducer.translateVocab({
                vocabId: vocab.id,
                ...queuePayload,
                locale,
            } as VocabTranslationJobData);
        }

        await this.vocabRepository.clearListCaches();

        return this.buildResponse(vocab);
    }

    /**
     * Creates a vocab from an API key's language pair/folder (quick-add). Sends one placeholder
     * textTarget with an empty `textTarget` string — that's what VocabMapper.prepareCreate()'s
     * `textTargets?.some(t => !t.textTarget)` checks for to queue the async AI-translation
     * pipeline. A genuinely empty array would never trigger it (`.some()` on `[]` is always false).
     */
    public async quickAdd(textSource: string, apiKey: ApiKeyWithFolder, userId: string, role: UserRole): Promise<VocabDto> {
        if (!apiKey.languageFolder) {
            throw new VocabBadRequestException('This API key has no language folder configured for quick-add');
        }

        const { languageFolder } = apiKey;

        return this.create(
            {
                textSource,
                sourceLanguageCode: languageFolder.sourceLanguageCode,
                targetLanguageCode: languageFolder.targetLanguageCode,
                languageFolderId: languageFolder.id,
                textTargets: [
                    {
                        textTarget: '',
                        grammar: '',
                        explanationSource: '',
                        explanationTarget: '',
                    },
                ],
            },
            userId,
            role,
        );
    }

    public async createBulk(createVocabData: VocabInput[], userId: string): Promise<VocabDto[]> {
        const vocabDtos = await Promise.all(createVocabData.map(async (data) => this.create(data, userId)));

        if (vocabDtos.length !== createVocabData.length) {
            throw new VocabBadRequestException('Failed to create all vocabularies');
        }

        await this.clearVocabCache();
        await this.clearVocabListCaches();

        return vocabDtos;
    }

    public async updateBulk(input: BulkUpdateInput, userId: string): Promise<VocabDto[]> {
        const { updates } = input;

        if (!updates.length) {
            throw new VocabBadRequestException('Updates are required');
        }

        const vocabDtos = await Promise.all(updates.map(async (update) => this.update(update.id, update.data, userId)));

        if (vocabDtos.length !== updates.length) {
            throw new VocabBadRequestException('Failed to update all vocabularies');
        }

        await this.clearVocabCache();
        await this.clearVocabListCaches();

        return vocabDtos;
    }

    public async findConflictsBySubject(query: VocabConflictBySubjectQuery, userId: string): Promise<PaginationDto<VocabDto>> {
        const { subjectId, page: queryPage, pageSize: queryPageSize, sortBy, sortOrder } = query;

        // Get pagination params
        const { page, pageSize, skip, take } = getPagination({
            page: queryPage,
            pageSize: queryPageSize,
            defaultPage: PaginationDto.DEFAULT_PAGE,
            defaultPageSize: PaginationDto.DEFAULT_PAGE_SIZE,
        });

        // Get order by
        const orderBy = getOrderBy(sortBy, sortOrder, 'createdAt') as Prisma.VocabOrderByWithRelationInput;

        // Count total vocabs using this subject
        const totalItems = await this.vocabRepository.countVocabsBySubjectId(subjectId, userId);

        if (totalItems === 0) {
            return this.vocabMapper.toPaginated([], 0, page, pageSize);
        }

        // Get paginated vocabs
        const vocabs = await this.vocabRepository.findVocabsBySubjectId(subjectId, userId, skip, take, orderBy);
        const vocabDtos = await this.buildResponseList(vocabs);

        return this.vocabMapper.toPaginated(vocabDtos, totalItems, page, pageSize);
    }

    /**
     * Update a vocabulary record
     * @param id - The vocabulary ID to update
     * @param updateVocabData - Partial vocabulary input data
     * @returns Promise<VocabDto> The updated vocabulary DTO
     * @throws NotFoundException when vocabulary is not found
     * @throws Error when validation fails
     * @throws PrismaError when database operation fails
     */
    public async update(id: string, updateVocabData: Partial<VocabUpdateInput>, userId: string, role?: UserRole): Promise<VocabDto> {
        const existingVocab = await this.vocabRepository.findById(id, userId);

        if (!existingVocab) {
            throw new VocabNotFoundException(id);
        }

        if (updateVocabData.sourceLanguageCode && updateVocabData.targetLanguageCode && updateVocabData.sourceLanguageCode === updateVocabData.targetLanguageCode) {
            throw new VocabBadRequestException('Source and target languages must be different');
        }

        if (updateVocabData.languageFolderId && updateVocabData.languageFolderId !== existingVocab.languageFolderId) {
            await this.assertSameLanguagePairFolder(updateVocabData.languageFolderId, existingVocab, userId);
        }

        const resolvedUpdateData = await this.resolveUpdateSubjects(updateVocabData, userId, role);

        const relatedWords = resolvedUpdateData.relatedWords;
        const vocab =
            relatedWords !== undefined
                ? await this.updateWithRelatedWords(id, resolvedUpdateData, userId)
                : await this.vocabRepository.update(id, this.vocabMapper.buildUpdateInput(resolvedUpdateData));

        await this.vocabRepository.clearListCaches();

        return this.buildResponse(vocab);
    }

    /**
     * Delete a vocabulary record
     * @param id - The vocabulary ID to delete
     * @param userId - Optional user ID to filter by
     * @returns Promise<VocabDto> The deleted vocabulary DTO
     * @throws NotFoundException when vocabulary is not found
     * @throws PrismaError when database operation fails or vocabulary not found
     */
    public async delete(id: string, userId?: string): Promise<VocabDto> {
        const existingVocab = await this.vocabRepository.findById(id, userId);
        if (!existingVocab) {
            throw new VocabNotFoundException(id);
        }
        await this.assertNotInTrainers([id]);

        const deletedSnapshot = await this.buildResponse(existingVocab);
        const vocab = await this.deleteOrRefuse(id, existingVocab.textSource, userId);

        await this.vocabRepository.clearListCaches();

        return deletedSnapshot.id === vocab.id ? deletedSnapshot : this.buildResponse(vocab);
    }

    public async deleteBulk(input: BulkDeleteInput, userId?: string): Promise<VocabDto[]> {
        const { ids } = input;

        if (!ids.length) {
            throw new VocabBadRequestException('Ids are required');
        }

        // All or nothing: one word in use blocks the whole request, so the user sees every blocked word and nothing is deleted.
        await this.assertNotInTrainers(ids);

        const vocabDtos = await Promise.all(ids.map(async (id) => this.delete(id, userId)));

        if (vocabDtos.length !== ids.length) {
            throw new VocabBadRequestException('Failed to delete all vocabularies');
        }

        await this.clearVocabCache();
        await this.clearVocabListCaches();

        return vocabDtos;
    }

    /**
     * Clear vocab cache
     */
    public async clearVocabCache(): Promise<void> {
        await this.vocabRepository.clearCache();
    }

    public async clearVocabCacheById(id: string): Promise<void> {
        await this.vocabRepository.clearCacheById(id);
    }

    public async clearVocabListCaches(): Promise<void> {
        await this.vocabRepository.clearListCaches();
    }

    public async updateVocabCacheFields(id: string, fields: Record<string, unknown>): Promise<void> {
        await this.vocabRepository.updateCacheFields(id, fields);
    }

    /**
     * Import vocabularies from CSV data
     * @param rows Array of CSV rows
     * @param queryParams Query parameters (languageFolderId, sourceLanguageCode, targetLanguageCode)
     * @param userId User ID
     * @returns Promise<CsvImportResponseDto> Import result summary
     */
    /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
    /* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
    /* eslint-disable @typescript-eslint/no-unsafe-return */
    public async importFromCsv(rows: CsvRowData[], queryParams: CsvImportQueryDto, userId: string): Promise<CsvImportResponseDto> {
        const { languageFolderId, sourceLanguageCode, targetLanguageCode }: CsvImportQueryDto = queryParams;
        const errors: CsvImportErrorDto[] = [];
        let created = 0;
        let updated = 0;

        if (sourceLanguageCode === targetLanguageCode) {
            throw new VocabBadRequestException('Source and target languages must be different');
        }

        const languageFolder = await this.vocabRepository.findLanguageFolderById(languageFolderId, userId);
        if (!languageFolder) {
            throw new LanguageFolderNotFoundException(languageFolderId);
        }

        // Pre-validate word types and subjects (collect errors instead of throwing)
        const wordTypesInCsv = new Set<string>();
        const subjectsInCsv = new Set<string>();

        rows.forEach((row: CsvRowData) => {
            const typedRow = assertCsvRowData(row);
            if (typedRow.wordType) {
                wordTypesInCsv.add(typedRow.wordType);
            }
            if (typedRow.subjects) {
                const subjectNames = CsvParserUtil.parseSubjects(typedRow.subjects);
                subjectNames.forEach((name) => subjectsInCsv.add(name));
            }
        });

        // OPTIMIZATION: Load all wordTypes and subjects at once instead of querying one by one
        const wordTypeErrors: string[] = [];
        const wordTypeMap = new Map<string, string>();

        if (wordTypesInCsv.size > 0) {
            const wordTypes = await this.vocabRepository.findWordTypesByNames(Array.from(wordTypesInCsv));

            // Create map: wordTypeName (lowercase) -> wordTypeId
            const foundWordTypeNames = new Set<string>();
            wordTypes.forEach((wt) => {
                const nameKey = wt.name.toLowerCase();
                wordTypeMap.set(nameKey, wt.id);
                foundWordTypeNames.add(nameKey);
                // Also handle partial matches
                Array.from(wordTypesInCsv).forEach((csvName) => {
                    const csvNameKey = csvName.toLowerCase();
                    if (wt.name.toLowerCase().includes(csvNameKey) && !wordTypeMap.has(csvNameKey)) {
                        wordTypeMap.set(csvNameKey, wt.id);
                        foundWordTypeNames.add(csvNameKey);
                    }
                });
            });

            // Check for missing word types
            for (const wordTypeName of wordTypesInCsv) {
                const nameKey = wordTypeName.toLowerCase();
                if (!foundWordTypeNames.has(nameKey) && !wordTypeMap.has(nameKey)) {
                    wordTypeErrors.push(`Word type '${wordTypeName}' not found. Please create it first.`);
                }
            }
        }

        // OPTIMIZATION: Load all subjects at once
        const subjectErrors: string[] = [];
        const subjectMap = new Map<string, string>();

        if (subjectsInCsv.size > 0) {
            const subjects = await this.vocabRepository.findSubjectsByNames(Array.from(subjectsInCsv), userId);

            // Create map: subjectName (lowercase) -> subjectId
            const foundSubjectNames = new Set<string>();
            subjects.forEach((s) => {
                const nameKey = s.name.toLowerCase();
                subjectMap.set(nameKey, s.id);
                foundSubjectNames.add(nameKey);
            });

            // Check for missing subjects
            for (const subjectName of subjectsInCsv) {
                const nameKey = subjectName.toLowerCase();
                if (!foundSubjectNames.has(nameKey)) {
                    subjectErrors.push(`Subject '${subjectName}' not found. Please create it first.`);
                }
            }
        }

        // Build related words map (union per textSource) and detect conflicts
        const relatedWordsMap = new Map<string, { synonyms: Set<string>; antonyms: Set<string>; related: Set<string> }>();

        rows.forEach((row: CsvRowData) => {
            const typedRow = assertCsvRowData(row);
            const key = typedRow.textSource.toLowerCase();

            let entry = relatedWordsMap.get(key);

            if (!entry) {
                entry = { synonyms: new Set(), antonyms: new Set(), related: new Set() };
                relatedWordsMap.set(key, entry);
            }

            if (typedRow.synonyms) {
                CsvParserUtil.parseRelatedWords(typedRow.synonyms).forEach((w) => entry.synonyms.add(w.toLowerCase()));
            }
            if (typedRow.antonyms) {
                CsvParserUtil.parseRelatedWords(typedRow.antonyms).forEach((w) => entry.antonyms.add(w.toLowerCase()));
            }
            if (typedRow.relatedWords) {
                CsvParserUtil.parseRelatedWords(typedRow.relatedWords).forEach((w) => entry.related.add(w.toLowerCase()));
            }
        });

        const relatedWordErrors: string[] = [];
        for (const [textSource, relations] of relatedWordsMap) {
            const conflicts = [...relations.synonyms].filter((w) => relations.antonyms.has(w));
            if (conflicts.length > 0) {
                relatedWordErrors.push(`Vocab '${textSource}': [${conflicts.join(', ')}] cannot be both synonym and antonym`);
            }
        }

        // If there are validation errors, add them to errors array and return early
        if (wordTypeErrors.length > 0 || subjectErrors.length > 0 || relatedWordErrors.length > 0) {
            const validationErrors: CsvImportErrorDto[] = [];

            wordTypeErrors.forEach((errorMsg) => {
                validationErrors.push({
                    row: 0,
                    error: errorMsg,
                    data: { textSource: '', textTarget: '', wordType: '' } as CsvRowDto,
                });
            });

            subjectErrors.forEach((errorMsg) => {
                validationErrors.push({
                    row: 0,
                    error: errorMsg,
                    data: { textSource: '', textTarget: '', subjects: '' } as CsvRowDto,
                });
            });

            relatedWordErrors.forEach((errorMsg) => {
                validationErrors.push({
                    row: 0,
                    error: errorMsg,
                    data: { textSource: '', textTarget: '' } as CsvRowDto,
                });
            });

            return new CsvImportResponseDto(0, 0, validationErrors, rows.length);
        }

        // Group rows by textSource
        const groupedByTextSource = new Map<string, CsvRowData[]>();
        rows.forEach((row: CsvRowData) => {
            const typedRow = assertCsvRowData(row);
            const textSource: string = typedRow.textSource.toLowerCase();
            if (!groupedByTextSource.has(textSource)) {
                groupedByTextSource.set(textSource, []);
            }
            const existingRows: CsvRowData[] | undefined = groupedByTextSource.get(textSource);
            if (existingRows) {
                existingRows.push(typedRow);
            }
        });

        // OPTIMIZATION: Pre-load all existing vocabs at once
        // Only check duplicates within the same folder (languageFolderId)
        const textSourcesArray = Array.from(groupedByTextSource.keys());
        const existingVocabs = await this.vocabRepository.findExistingVocabsForCsvImport({
            userId,
            sourceLanguageCode,
            targetLanguageCode,
            languageFolderId,
            textSources: textSourcesArray,
        });

        const existingVocabMap = new Map<string, CsvImportExistingVocab>();
        existingVocabs.forEach((v) => {
            const mapKey = `${v.textSource.toLowerCase()}:${v.languageFolderId}`;
            existingVocabMap.set(mapKey, v);
        });

        // OPTIMIZATION: Process in batches to avoid large transactions and timeout
        const BATCH_SIZE = 20;
        const groupedArray = Array.from(groupedByTextSource.entries());

        for (let i = 0; i < groupedArray.length; i += BATCH_SIZE) {
            const batch = groupedArray.slice(i, i + BATCH_SIZE);

            await Promise.all(
                batch.map(async ([textSource, textTargetRows]) => {
                    const outcome = await this.vocabRepository
                        .executeCsvImportGroupTransaction(
                            {
                                textSource,
                                textTargetRows,
                                userId,
                                sourceLanguageCode,
                                targetLanguageCode,
                                languageFolderId,
                                wordTypeMap,
                                subjectMap,
                                existingVocabMap,
                            },
                            { maxWait: 10000, timeout: 30000 },
                        )
                        .then((r) => ({ ok: true as const, ...r }))
                        .catch((txError: unknown) => ({ ok: false as const, error: txError }));

                    if (outcome.ok) {
                        created += outcome.created;
                        updated += outcome.updated;

                        const relations = relatedWordsMap.get(textSource);
                        if (relations && (relations.synonyms.size > 0 || relations.antonyms.size > 0 || relations.related.size > 0)) {
                            const words = [
                                ...[...relations.synonyms].map((w) => ({ freeText: w, isSynonym: true, isAntonym: false, isRelated: false })),
                                ...[...relations.antonyms].map((w) => ({ freeText: w, isSynonym: false, isAntonym: true, isRelated: false })),
                                ...[...relations.related].map((w) => ({ freeText: w, isSynonym: false, isAntonym: false, isRelated: true })),
                            ];

                            try {
                                await this.vocabRelatedWordRepository.upsertSymmetricSet(outcome.vocabId, words);
                            } catch (relatedWordsError: unknown) {
                                errors.push({
                                    row: 0,
                                    error: `Vocab '${textSource}': failed to save related words — ${this.getErrorMessage(relatedWordsError)}`,
                                    data: { textSource, textTarget: '' } as CsvRowDto,
                                });
                            }
                        }

                        return;
                    }

                    const { error } = outcome;
                    if (error instanceof Error && error.message.includes('P2002')) {
                        const firstRow = textTargetRows.length > 0 ? textTargetRows[0] : undefined;
                        if (firstRow) {
                            errors.push({
                                row:
                                    rows.findIndex((r: CsvRowData) => {
                                        const typedR = assertCsvRowData(r);
                                        return typedR.textSource.toLowerCase() === textSource;
                                    }) + 1,
                                error: `Vocabulary '${textSource}' already exists with the same language combination`,
                                data: firstRow as CsvRowDto,
                            });
                        }
                        return;
                    }

                    const errorMessage = this.getErrorMessage(error);
                    const errorRow = textTargetRows.length > 0 ? textTargetRows[0] : undefined;
                    if (errorRow) {
                        this.logger.error(
                            `CSV Import Error Details: ${JSON.stringify({
                                textSource,
                                error: errorMessage,
                                firstRow: errorRow,
                                userId,
                                languageFolderId,
                                sourceLanguageCode,
                                targetLanguageCode,
                            })}`,
                        );

                        errors.push({
                            row:
                                rows.findIndex((r: CsvRowData) => {
                                    const typedR = assertCsvRowData(r);
                                    return typedR.textSource.toLowerCase() === textSource;
                                }) + 1,
                            error: errorMessage,
                            data: errorRow as CsvRowDto,
                        });
                    }
                }),
            );
        }

        // Clear cache after import
        await this.clearVocabCache();
        await this.clearVocabListCaches();

        return new CsvImportResponseDto(created, updated, errors, rows.length);
    }

    /**
     * Export vocabularies to CSV buffer
     * @param query Query parameters for filtering
     * @param userId User ID
     * @returns Promise<Buffer> CSV file buffer
     */
    public async exportToCsv(query: VocabQueryParamsInput, userId: string): Promise<Buffer> {
        const queryWithHighLimit = { ...query, pageSize: 10000 };
        const paginatedResult = await this.find(queryWithHighLimit, userId);
        const vocabs = paginatedResult.items;

        return CsvParserUtil.generateCsvBuffer(vocabs);
    }

    /**
     * For each word of the user in the list, the trainers that still hold it (empty when it is free). Words of other
     * users and unknown ids are left out. Keeps the order of the request and drops duplicates.
     */
    public async findTrainerConflicts(vocabIds: string[], userId: string): Promise<VocabTrainerConflict[]> {
        const uniqueIds = [...new Set(vocabIds)];
        const [vocabs, usage] = await Promise.all([this.vocabRepository.findByIds(uniqueIds, userId), this.vocabRepository.findTrainerUsage(uniqueIds, userId)]);

        const ownedById = new Map(vocabs.map((vocab) => [vocab.id, vocab]));
        const trainersByVocabId = new Map<string, VocabTrainerConflict['trainers']>();
        for (const row of usage) {
            const trainers = trainersByVocabId.get(row.vocabId) ?? [];
            trainersByVocabId.set(row.vocabId, [...trainers, { id: row.trainerId, name: row.trainerName, mode: row.trainerMode }]);
        }

        return uniqueIds.flatMap((vocabId) => {
            const vocab = ownedById.get(vocabId);
            if (!vocab) {
                return [];
            }

            return [{ vocabId, textSource: vocab.textSource, trainers: trainersByVocabId.get(vocabId) ?? [] }];
        });
    }

    /** Validates and saves the vocab row and its initial related words. Throws before anything is saved when the write fails. */
    private async persistNewVocab(createVocabData: VocabInput, userId: string, role?: UserRole): Promise<PersistedVocab> {
        const { sourceLanguageCode, targetLanguageCode, languageFolderId }: VocabInput = createVocabData;

        if (sourceLanguageCode === targetLanguageCode) {
            throw new VocabBadRequestException('Source and target languages must be different');
        }

        const languageFolder = await this.vocabRepository.findLanguageFolderById(languageFolderId, userId);
        if (!languageFolder) {
            throw new LanguageFolderNotFoundException(languageFolderId);
        }

        const resolvedTextTargets = await Promise.all(
            (createVocabData.textTargets ?? []).map(async (target): Promise<ResolvedTextTargetInput> => {
                const subjectIds = await this.resolveSubjectRefs(target.subjects ?? [], userId, role);
                return {
                    textTarget: target.textTarget,
                    grammar: target.grammar,
                    explanationSource: target.explanationSource,
                    explanationTarget: target.explanationTarget,
                    wordTypeId: target.wordTypeId,
                    vocabExamples: target.vocabExamples,
                    subjectIds,
                };
            }),
        );

        const resolvedTopLevelSubjectIds = await this.resolveSubjectRefs(createVocabData.subjects ?? [], userId, role);

        const resolvedInput: ResolvedVocabInput = {
            ...createVocabData,
            textTargets: resolvedTextTargets,
            subjectIds: resolvedTopLevelSubjectIds,
        };

        const { prismaCreate, shouldQueueTranslation, queuePayload } = this.vocabMapper.prepareCreate(resolvedInput, userId);
        const relatedWords = createVocabData.relatedWords ?? [];

        let vocab: Awaited<ReturnType<VocabRepository['create']>>;

        if (relatedWords.length > 0) {
            vocab = await this.createWithInitialRelatedWords(
                prismaCreate,
                relatedWords,
                createVocabData.languageFolderId,
                userId,
                createVocabData.textSource,
                createVocabData.sourceLanguageCode,
                createVocabData.targetLanguageCode,
            );
        } else {
            const { createdVocab, backfillIds } = await this.vocabRepository.inTransaction(async (tx) => {
                const created = await this.vocabRepository.createInTransaction(prismaCreate, tx);
                const ids = await this.vocabRelatedWordRepository.upgradeFreeTextToLinkedInTransaction(tx, {
                    id: created.id,
                    textSource: createVocabData.textSource,
                    languageFolderId: createVocabData.languageFolderId,
                    userId,
                    sourceLanguageCode: createVocabData.sourceLanguageCode,
                    targetLanguageCode: createVocabData.targetLanguageCode,
                });

                return { createdVocab: created, backfillIds: ids };
            });
            vocab = createdVocab;
            await this.vocabRelatedWordRepository.clearCacheByVocabIds(backfillIds);
        }

        return { vocab, shouldQueueTranslation, queuePayload };
    }

    /**
     * A query vector is a pure function of (query text, model, dimensions) — it
     * does not depend on vocab data, so adding or deleting vocabs can never make
     * a cached entry wrong. The cache key includes the model's spec id, so after
     * a switch the new serving model never reads a vector from the old one.
     *
     * Stored as base64 Float32Array (~3KB) rather than JSON (~15KB): Gemini
     * returns float32 anyway, so JSON spends ~17 significant digits on values
     * carrying ~7, and this Redis is capped at 64Mi shared with BullMQ and the
     * vocab cache.
     */
    private async getQueryVector(query: string, spec: EmbeddingModelSpec): Promise<number[]> {
        const cacheKey = `embed:${embeddingSpecId(spec)}:${createHash('sha256').update(query.normalize('NFC')).digest('hex')}`;

        const cached = await this.redisService.get(RedisPrefix.CACHE, cacheKey);
        if (cached) {
            const buffer = Buffer.from(cached, 'base64');
            return Array.from(new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / Float32Array.BYTES_PER_ELEMENT));
        }

        const vector = await this.embeddingProvider.embed(query, 'RETRIEVAL_QUERY', spec);
        const encoded = Buffer.from(new Float32Array(vector).buffer).toString('base64');
        await this.redisService.set(RedisPrefix.CACHE, cacheKey, encoded, QUERY_VECTOR_CACHE_TTL_SECONDS);

        return vector;
    }

    private async fallbackSubstringSearch(query: string, userId: string, limit: number, languageFolderId?: string): Promise<VocabDto[]> {
        const paginated = await this.find({ textSource: query, languageFolderId, page: 1, pageSize: limit } as VocabQueryParamsInput, userId);
        return paginated.items;
    }

    /**
     * Keeps the grouped response shape when the breaker is open, so the client
     * renders a degraded result set instead of having to handle a second shape.
     * Grouping happens here rather than in SQL — the fallback is already capped
     * to one page, so there is nothing large to group.
     */
    private async fallbackGroupedSubstringSearch(query: string, userId: string, limit: number): Promise<VocabSearchGroupDto[]> {
        const vocabs = await this.fallbackSubstringSearch(query, userId, limit);

        const byFolder = new Map<string, VocabDto[]>();
        for (const vocab of vocabs) {
            const existing = byFolder.get(vocab.languageFolderId);
            if (existing) {
                existing.push(vocab);
            } else {
                byFolder.set(vocab.languageFolderId, [vocab]);
            }
        }

        // Best-effort: a name lookup failure here means the breaker is ALREADY
        // open for the primary path, so swallow rather than compound the outage
        // with a second failure — the client falls back to the language label.
        const folders = await this.languageFolderRepository.findNamesByIds([...byFolder.keys()], userId).catch(() => []);
        const folderNameById = new Map(folders.map((folder) => [folder.id, folder.name]));

        return [...byFolder].map(([languageFolderId, folderVocabs]) => new VocabSearchGroupDto(languageFolderId, folderNameById.get(languageFolderId) ?? null, folderVocabs));
    }

    private async buildResponse(vocab: ConstructorParameters<typeof VocabDto>[0]): Promise<VocabDto> {
        const vocabDtos = await this.buildResponseList([vocab]);
        const [vocabDto] = vocabDtos;

        return vocabDto;
    }

    private async buildResponseList(vocabs: ConstructorParameters<typeof VocabDto>[0][]): Promise<VocabDto[]> {
        const relatedWordsByVocabId = await this.vocabRelatedWordRepository.findByVocabIds(vocabs.map((vocab) => vocab.id));

        return this.vocabMapper.toResponseList(
            vocabs.map((vocab) => ({
                ...vocab,
                relatedWords: this.vocabRelatedWordMapper.toGroupedDto(relatedWordsByVocabId.get(vocab.id) ?? []),
            })),
        );
    }

    private async createWithInitialRelatedWords(
        prismaCreate: Prisma.VocabCreateInput,
        relatedWords: VocabInput['relatedWords'],
        languageFolderId: string,
        userId: string,
        textSource: string,
        sourceLanguageCode: string,
        targetLanguageCode: string,
    ): Promise<Awaited<ReturnType<VocabRepository['create']>>> {
        const { vocab, affectedVocabIds } = await this.vocabRepository.inTransaction(async (tx) => {
            const createdVocab = await this.vocabRepository.createInTransaction(prismaCreate, tx);
            const normalizedWords = normalizeAndValidateRelatedWords(createdVocab.id, relatedWords ?? []);
            await this.assertLinkedVocabsSamePairInTransaction(normalizedWords, userId, { sourceLanguageCode, targetLanguageCode }, tx);
            const affectedIds = await this.vocabRelatedWordRepository.upsertSymmetricSetInTransaction(tx, createdVocab.id, normalizedWords);
            const backfillIds = await this.vocabRelatedWordRepository.upgradeFreeTextToLinkedInTransaction(tx, {
                id: createdVocab.id,
                textSource,
                languageFolderId,
                userId,
                sourceLanguageCode,
                targetLanguageCode,
            });

            return {
                vocab: createdVocab,
                affectedVocabIds: [...affectedIds, ...backfillIds],
            };
        });

        await this.vocabRepository.setCacheById(vocab);
        await this.vocabRelatedWordRepository.clearCacheByVocabIds(affectedVocabIds);

        return vocab;
    }

    private async updateWithRelatedWords(vocabId: string, updateVocabData: Partial<VocabUpdateInput>, userId: string): Promise<Awaited<ReturnType<VocabRepository['update']>>> {
        const { vocab, affectedVocabIds } = await this.vocabRepository.inTransaction(async (tx) => {
            const updatedVocab = await this.vocabRepository.updateInTransaction(vocabId, this.vocabMapper.buildUpdateInput(updateVocabData), tx);
            const normalizedWords = normalizeAndValidateRelatedWords(vocabId, updateVocabData.relatedWords ?? []);
            // Check against the pair the vocab has after this update, since the update may change the codes.
            await this.assertLinkedVocabsSamePairInTransaction(normalizedWords, userId, updatedVocab, tx);
            const relatedWordCacheIds = await this.vocabRelatedWordRepository.upsertSymmetricSetInTransaction(tx, vocabId, normalizedWords);

            return {
                vocab: updatedVocab,
                affectedVocabIds: relatedWordCacheIds,
            };
        });

        await this.vocabRepository.setCacheById(vocab);
        await this.vocabRelatedWordRepository.clearCacheByVocabIds(affectedVocabIds);

        return vocab;
    }

    /**
     * Helper method to safely extract error message
     */
    private getErrorMessage(error: unknown): string {
        if (error instanceof Error) {
            return error.message;
        }
        return 'Unknown error';
    }

    private getLinkedVocabIds(words: Array<Pick<NormalizedRelatedWordInput, 'linkedVocabId'>>): string[] {
        return words.map((word) => word.linkedVocabId).filter((linkedVocabId): linkedVocabId is string => Boolean(linkedVocabId));
    }

    private async assertLinkedVocabsSamePairInTransaction(
        words: NormalizedRelatedWordInput[],
        userId: string,
        sourcePair: LanguagePair,
        tx: Prisma.TransactionClient,
    ): Promise<void> {
        const linkedVocabIds = this.getLinkedVocabIds(words);
        const linkedVocabs = await this.vocabRepository.findByIdsInTransaction(linkedVocabIds, userId, tx);

        assertLinkedVocabsSharePair(linkedVocabIds, linkedVocabs, sourcePair);
    }

    /**
     * A word can only move to a folder that belongs to the user and has the same language pair as the word.
     * Checked here, not only in the MCP tools, so the REST update path follows the same rule.
     */
    private async assertSameLanguagePairFolder(languageFolderId: string, vocab: { sourceLanguageCode: string; targetLanguageCode: string }, userId: string): Promise<void> {
        const folder = await this.languageFolderRepository.findById(languageFolderId, userId);
        if (!folder) {
            throw new LanguageFolderNotFoundException(languageFolderId);
        }
        if (folder.sourceLanguageCode !== vocab.sourceLanguageCode || folder.targetLanguageCode !== vocab.targetLanguageCode) {
            throw new VocabFolderLanguageMismatchException();
        }
    }

    /**
     * Resolves name-based subject refs on each text target of an update payload into
     * subjectIds (auto-creating subjects as needed), merging with any ids already present.
     * UpdateTextTargetInput accepts `subjects` for parity with create, but the mapper only
     * reads `subjectIds`, so resolution must happen before buildUpdateInput.
     */
    private async resolveUpdateSubjects(updateVocabData: Partial<VocabUpdateInput>, userId: string, role?: UserRole): Promise<Partial<VocabUpdateInput>> {
        if (!updateVocabData.textTargets?.length) {
            return updateVocabData;
        }

        const resolvedTextTargets = await Promise.all(
            updateVocabData.textTargets.map(async (target) => {
                if (target.subjectIds?.length) {
                    await this.resolveSubjectRefs(
                        [...new Set(target.subjectIds)].map((id) => ({ id })),
                        userId,
                        role,
                    );
                }
                if (!target.subjects?.length) {
                    return target;
                }
                const resolvedIds = await this.resolveSubjectRefs(target.subjects, userId, role);
                return {
                    ...target,
                    subjectIds: [...new Set([...(target.subjectIds ?? []), ...resolvedIds])],
                };
            }),
        );

        return { ...updateVocabData, textTargets: resolvedTextTargets };
    }

    private async resolveSubjectRefs(refs: SubjectRefInput[], userId: string, role?: UserRole): Promise<string[]> {
        if (!refs.length) return [];

        const idRefs = refs.filter((r): r is { id: string } => Boolean(r.id));
        const nameRefs = refs.filter((r): r is { name: string } => !r.id && Boolean(r.name));

        const resolvedIds: string[] = [];

        if (idRefs.length) {
            const ids = idRefs.map((r) => r.id);
            const valid = await this.subjectService.findByIds(ids, userId);
            if (valid.length !== ids.length) {
                throw new VocabBadRequestException('One or more subjects do not belong to you');
            }
            resolvedIds.push(...ids);
        }

        if (nameRefs.length) {
            const upserted = await Promise.all(
                nameRefs.map(async (r) => {
                    const normalized = normalizeSubjectName(r.name);
                    const dto = await this.subjectService.upsertByName(normalized, userId, role);
                    return dto.id;
                }),
            );
            resolvedIds.push(...upserted);
        }

        return resolvedIds;
    }

    /** Refuses with VocabInUse when any of the words is still in a trainer. Lists the first 3 trainers of each blocked word. */
    private async assertNotInTrainers(vocabIds: string[]): Promise<void> {
        const usage = await this.vocabRepository.findTrainerUsage(vocabIds);
        if (usage.length === 0) {
            return;
        }

        const blocked = new Map<string, TVocabInUse>();
        for (const row of usage) {
            const entry = blocked.get(row.vocabId) ?? { vocabId: row.vocabId, textSource: row.textSource, trainerCount: 0, sampleTrainers: [] };
            blocked.set(row.vocabId, {
                ...entry,
                trainerCount: entry.trainerCount + 1,
                sampleTrainers: entry.sampleTrainers.length < 3 ? [...entry.sampleTrainers, { id: row.trainerId, name: row.trainerName }] : entry.sampleTrainers,
            });
        }

        throw new VocabInUseException(Array.from(blocked.values()));
    }

    /**
     * The database refuses to delete a word that is still in a trainer (foreign key NO ACTION). A trainer can be assigned
     * between the check above and the delete, so that P2003 is turned into the same conflict instead of a generic 409.
     */
    private async deleteOrRefuse(id: string, textSource: string, userId?: string): Promise<Awaited<ReturnType<VocabRepository['delete']>>> {
        try {
            return await this.vocabRepository.delete(id, userId);
        } catch (error: unknown) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
                await this.assertNotInTrainers([id]);

                throw new VocabInUseException([{ vocabId: id, textSource, trainerCount: 1, sampleTrainers: [] }]);
            }

            throw error;
        }
    }
}
