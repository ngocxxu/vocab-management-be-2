import { ConfigRepository } from '@/domains/platform/config/repositories';
import { ConfigService } from '@/domains/platform/config/services/config.service';
import { PrismaService } from '@/shared/services/prisma.service';
import { QuestionType, TrainerMode, TrainerStatus, User } from '@prisma/client';
import { FsrsRepository } from '../../vocab/repositories/fsrs.repository';
import { VocabTrainerInput } from '../dto';
import { VocabTrainerRepository } from '../repositories';
import { FsrsDefaultsService } from './fsrs-defaults.service';
import { VocabTrainerService } from './vocab-trainer.service';

// Runs against a real Postgres, the same test database as vocab-trainer.service.fsrs.integration.spec.ts:
//   FSRS_TEST_DATABASE_URL=postgresql://admin:admin@localhost:5433/vocab_fsrs_test?schema=public npx jest --config=jest.json vocab-trainer.service.fsrs-split
const databaseUrl = process.env.FSRS_TEST_DATABASE_URL;
const describeWithDb = databaseUrl ? describe : describe.skip;

describeWithDb('VocabTrainerService FSRS split (real Postgres)', () => {
    // Built in beforeAll: the body of a skipped describe still runs, and there is no database URL then.
    let prisma: PrismaService;
    let service: VocabTrainerService;

    let user: User;
    let folderId: string;
    let words: string[];
    let wordWithoutTranslation: string;
    const reminders = { sync: jest.fn(), cancelForTrainer: jest.fn() };

    const input = (overrides: Partial<VocabTrainerInput> = {}): VocabTrainerInput =>
        ({
            name: 'FSRS trainer',
            status: TrainerStatus.PENDING,
            questionType: QuestionType.FLIP_CARD,
            mode: TrainerMode.FSRS,
            vocabAssignmentIds: words,
            ...overrides,
        }) as VocabTrainerInput;

    const cardsOf = async (trainerId: string) => prisma.vocabFsrsCard.findMany({ where: { vocabTrainerId: trainerId } });

    const trainerRow = async (trainerId: string) => prisma.vocabTrainer.findUniqueOrThrow({ where: { id: trainerId }, include: { vocabAssignments: true } });

    const createVocab = async (textSource: string, withTranslation: boolean): Promise<string> => {
        const vocab = await prisma.vocab.create({
            data: {
                textSource,
                sourceLanguageCode: 'en',
                targetLanguageCode: 'vi',
                userId: user.id,
                languageFolderId: folderId,
                ...(withTranslation ? { textTargets: { create: [{ textTarget: `${textSource}-vi` }] } } : {}),
            },
        });

        return vocab.id;
    };

    beforeAll(async () => {
        prisma = new PrismaService({ datasources: { db: { url: databaseUrl } } });
        const unused = {} as never;
        const defaults = new FsrsDefaultsService(new ConfigService(new ConfigRepository(prisma)));
        // Order: repository, AI, mastery, logger, FSRS repository, defaults, FSRS reminder, attempt, reminder settings.
        service = new VocabTrainerService(
            new VocabTrainerRepository(prisma),
            unused,
            unused,
            unused,
            new FsrsRepository(prisma),
            defaults,
            reminders as never,
            unused,
            {
                onTrainerRemoved: jest.fn().mockResolvedValue(undefined),
                setRemindersEnabled: jest.fn(),
            } as never,
            {} as never,
        );
        await prisma.$connect();
    });

    afterAll(async () => {
        await prisma.user.deleteMany({ where: { email: { startsWith: 'fsrs-split-spec' } } });
        await prisma.$disconnect();
    });

    beforeEach(async () => {
        await prisma.user.deleteMany({ where: { email: { startsWith: 'fsrs-split-spec' } } });
        await prisma.language.upsert({ where: { code: 'en' }, update: {}, create: { code: 'en', name: 'English' } });
        await prisma.language.upsert({ where: { code: 'vi' }, update: {}, create: { code: 'vi', name: 'Vietnamese' } });

        user = await prisma.user.create({ data: { email: `fsrs-split-spec-${Date.now()}@example.com`, firstName: 'A', lastName: 'B' } });
        const folder = await prisma.languageFolder.create({ data: { name: 'f', folderColor: '#000', userId: user.id, sourceLanguageCode: 'en', targetLanguageCode: 'vi' } });
        folderId = folder.id;

        // 31 words with a translation: one over the limit of 30.
        words = [];
        for (let index = 0; index < 31; index += 1) {
            words.push(await createVocab(`word${index}`, true));
        }
        wordWithoutTranslation = await createVocab('no-translation', false);
        reminders.sync.mockClear();
    });

    test('31 words make two FSRS trainers of 16 and 15 words, each with its own cards', async () => {
        // Act
        const response = await service.create(input({ vocabAssignmentIds: words }), user.id);

        // Assert
        const ids = response.splitTrainerIds ?? [];
        expect(ids).toHaveLength(2);
        expect(response.id).toBe(ids[0]);
        const [first, second] = await Promise.all(ids.map(trainerRow));
        expect(first.name).toBe('FSRS trainer (1/2)');
        expect(second.name).toBe('FSRS trainer (2/2)');
        expect(first.vocabAssignments).toHaveLength(16);
        expect(second.vocabAssignments).toHaveLength(15);
        // Two directions by default: 2 cards per word.
        expect(await cardsOf(ids[0])).toHaveLength(32);
        expect(await cardsOf(ids[1])).toHaveLength(30);
    });

    test('every word lands in exactly one of the split trainers', async () => {
        // Act
        const response = await service.create(input({ vocabAssignmentIds: words }), user.id);

        // Assert
        const assigned = (await Promise.all((response.splitTrainerIds ?? []).map(trainerRow))).flatMap((trainer): string[] =>
            trainer.vocabAssignments.map((assignment): string => assignment.vocabId),
        );
        expect(assigned).toHaveLength(31);
        expect(new Set(assigned)).toEqual(new Set(words));
    });

    test('each split trainer gets its own reminder sync', async () => {
        // Act
        const response = await service.create(input({ vocabAssignmentIds: words }), user.id);

        // Assert
        const syncedTrainerIds = reminders.sync.mock.calls.map((call: unknown[]): unknown => call[1]);
        expect(syncedTrainerIds).toEqual(response.splitTrainerIds);
    });

    test('every split trainer keeps the FSRS settings of the create', async () => {
        // Act
        const response = await service.create(input({ vocabAssignmentIds: words, fsrsNewPerDay: 5 }), user.id);

        // Assert
        const rows = await Promise.all((response.splitTrainerIds ?? []).map(trainerRow));
        expect(rows.map((row) => row.fsrsNewPerDay)).toEqual([5, 5]);
    });

    test('a word without a translation is reported even when it lands in the second trainer', async () => {
        // Arrange: 32 picks, so the last one (no translation) lands in the second trainer.
        const picks = [...words, wordWithoutTranslation];

        // Act
        const response = await service.create(input({ vocabAssignmentIds: picks }), user.id);

        // Assert
        const ids = response.splitTrainerIds ?? [];
        expect(await cardsOf(ids[0])).toHaveLength(32);
        expect(await cardsOf(ids[1])).toHaveLength(30);
        expect(response.fsrsSkippedVocabIds).toEqual([wordWithoutTranslation]);
    });
});
