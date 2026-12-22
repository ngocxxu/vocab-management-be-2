import { PaginationDto } from '@/shared/dto/pagination.dto';
import { Prisma } from '@prisma/client';
import { VocabDto, VocabRelatedWordsDto } from '../dto';
import { VocabUpdateInput, UpdateTextTargetInput } from '../dto/vocab-update.input';
import { CreateTextTargetInput, VocabInput } from '../dto/vocab.input';

type VocabEntity = ConstructorParameters<typeof VocabDto>[0];
type VocabEntityWithRelatedWords = VocabEntity & { relatedWords?: VocabRelatedWordsDto };

export type VocabTranslationQueuePayload = {
    vocabId: string;
    textSource: string;
    sourceLanguageCode: string;
    targetLanguageCode: string;
    subjectIds: string[];
    userId: string;
};

export type ResolvedTextTargetInput = Omit<CreateTextTargetInput, 'subjects'> & { subjectIds: string[] };
export type ResolvedVocabInput = Omit<VocabInput, 'textTargets' | 'subjects'> & {
    textTargets: ResolvedTextTargetInput[];
    subjectIds: string[];
};

export class VocabMapper {
    public prepareCreate(
        input: ResolvedVocabInput,
        userId: string,
    ): {
        prismaCreate: Prisma.VocabCreateInput;
        shouldQueueTranslation: boolean;
        queuePayload: Omit<VocabTranslationQueuePayload, 'vocabId'> | null;
    } {
        const { textSource, sourceLanguageCode, targetLanguageCode, textTargets, languageFolderId } = input;

        const shouldQueueTranslation = Boolean(textSource) && Boolean(textTargets?.some((t) => !t.textTarget));
        const emptyTextTarget = textTargets?.find((t) => !t.textTarget || t.textTarget.trim() === '');
        const subjectIdsForTranslation = emptyTextTarget?.subjectIds?.length ? emptyTextTarget.subjectIds : (input.subjectIds ?? []);

        const textTargetsToCreate =
            shouldQueueTranslation && !textTargets?.length
                ? [
                      {
                          textTarget: '',
                          grammar: '',
                          explanationSource: '',
                          explanationTarget: '',
                          subjectIds: subjectIdsForTranslation,
                      },
                  ]
                : textTargets;

        const prismaCreate: Prisma.VocabCreateInput = {
            textSource,
            sourceLanguage: { connect: { code: sourceLanguageCode } },
            targetLanguage: { connect: { code: targetLanguageCode } },
            languageFolder: { connect: { id: languageFolderId } },
            user: { connect: { id: userId } },
            textTargets: {
                create: (textTargetsToCreate ?? []).map((t) => this.mapTextTargetCreate(t)),
            },
        };

        const queuePayload = shouldQueueTranslation
            ? {
                  textSource,
                  sourceLanguageCode,
                  targetLanguageCode,
                  subjectIds: subjectIdsForTranslation,
                  userId,
              }
            : null;

        return { prismaCreate, shouldQueueTranslation, queuePayload };
    }

    public buildUpdateInput(updateVocabData: Partial<VocabUpdateInput>): Prisma.VocabUpdateInput {
        return {
            ...(updateVocabData.textSource && { textSource: updateVocabData.textSource }),
            // Relation connects only: mixing scalar foreign keys with a relation connect fails Prisma validation.
            ...(updateVocabData.sourceLanguageCode && {
                sourceLanguage: { connect: { code: updateVocabData.sourceLanguageCode } },
            }),
            ...(updateVocabData.targetLanguageCode && {
                targetLanguage: { connect: { code: updateVocabData.targetLanguageCode } },
            }),
            ...(updateVocabData.languageFolderId && { languageFolder: { connect: { id: updateVocabData.languageFolderId } } }),
            ...(updateVocabData.textTargets && {
                textTargets: {
                    deleteMany: {},
                    create: updateVocabData.textTargets.map((t) => this.mapTextTargetForUpdate(t)),
                },
            }),
        };
    }

    public toResponse(vocab: VocabEntityWithRelatedWords): VocabDto {
        return new VocabDto(vocab);
    }

    public toResponseList(vocabs: VocabEntityWithRelatedWords[]): VocabDto[] {
        return vocabs.map((v) => this.toResponse(v));
    }

    public toPaginated(items: VocabDto[], totalItems: number, page: number, pageSize: number): PaginationDto<VocabDto> {
        return new PaginationDto<VocabDto>(items, totalItems, page, pageSize);
    }

    private mapTextTargetCreate(target: ResolvedTextTargetInput): Prisma.TextTargetCreateWithoutVocabInput {
        return {
            textTarget: target.textTarget,
            grammar: target.grammar,
            explanationSource: target.explanationSource,
            explanationTarget: target.explanationTarget,
            ...(target.subjectIds?.length && {
                textTargetSubjects: {
                    create: target.subjectIds.map((subjectId: string) => ({ subjectId })),
                },
            }),
            ...(target.wordTypeId && {
                wordType: { connect: { id: target.wordTypeId } },
            }),
            ...(target.vocabExamples?.length && {
                vocabExamples: {
                    create: target.vocabExamples.map((e) => ({
                        source: e.source,
                        target: e.target,
                    })),
                },
            }),
        };
    }

    private mapTextTargetForUpdate(target: UpdateTextTargetInput): Prisma.TextTargetCreateWithoutVocabInput {
        return {
            textTarget: target.textTarget || '',
            grammar: target.grammar || '',
            explanationSource: target.explanationSource || '',
            explanationTarget: target.explanationTarget || '',
            ...(target.subjectIds?.length && {
                textTargetSubjects: {
                    create: target.subjectIds.map((subjectId: string) => ({ subjectId })),
                },
            }),
            ...(target.wordTypeId && {
                wordType: { connect: { id: target.wordTypeId } },
            }),
            ...(target.vocabExamples?.length && {
                vocabExamples: {
                    create: target.vocabExamples
                        .filter((e): e is { source: string; target: string } => Boolean(e.source) && Boolean(e.target))
                        .map((e) => ({
                            source: e.source,
                            target: e.target,
                        })),
                },
            }),
        };
    }
}
