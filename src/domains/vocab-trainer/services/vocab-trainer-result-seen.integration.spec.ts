import { PrismaService } from '@/shared/services/prisma.service';
import { randomUUID } from 'crypto';
import { VocabTrainerRepository } from '../repositories';

// Runs against a real Postgres. No Redis is needed:
//   FSRS_TEST_DATABASE_URL=postgresql://admin:admin@localhost:5433/vocab_fsrs_test?schema=public pnpm test vocab-trainer-result-seen.integration

const databaseUrl = process.env.FSRS_TEST_DATABASE_URL;
const describeWithDb = databaseUrl ? describe : describe.skip;

const SPEC_EMAIL = 'result-seen-spec';
const SUBMITTED_AT = new Date('2026-12-28T10:00:00.000Z');

describeWithDb('Result seen flag on the latest submit (real Postgres)', () => {
    let prisma: PrismaService;
    let repository: VocabTrainerRepository;
    let owner: { id: string };
    let stranger: { id: string };
    let trainerId: string;

    const seedUser = async (label: string) =>
        prisma.user.create({ data: { email: `${SPEC_EMAIL}-${label}-${randomUUID()}@example.com`, firstName: 'Ada', lastName: 'Lovelace', role: 'MEMBER' } });
    const seedAttempt = async (gradingStatus: string, resultSeenAt: Date | null = null) =>
        prisma.vocabTrainerAttempt.create({
            data: {
                trainerId,
                userId: owner.id,
                kind: 'fill-in-blank',
                submittedAt: SUBMITTED_AT,
                countsAsAttempt: true,
                gradingStatus,
                regradeCount: 0,
                answersSnapshot: {},
                resultSeenAt,
            },
        });
    const attemptRow = async () => prisma.vocabTrainerAttempt.findUniqueOrThrow({ where: { trainerId } });

    beforeAll(async () => {
        prisma = new PrismaService({ datasources: { db: { url: databaseUrl } } });
        await prisma.$connect();
        repository = new VocabTrainerRepository(prisma);
    });

    afterAll(async () => {
        await prisma.user.deleteMany({ where: { email: { startsWith: SPEC_EMAIL } } });
        await prisma.$disconnect();
    });

    beforeEach(async () => {
        await prisma.user.deleteMany({ where: { email: { startsWith: SPEC_EMAIL } } });
        owner = await seedUser('owner');
        stranger = await seedUser('stranger');
        const trainer = await prisma.vocabTrainer.create({
            data: { name: 'Fill in', status: 'PENDING', questionType: 'FILL_IN_THE_BLANK', reminderRepeat: 0, reminderMaxRepeat: 6, reminderSpacingDays: 2, userId: owner.id },
        });
        trainerId = trainer.id;
    });

    it('stamps a graded submit the first time the learner opens it', async () => {
        await seedAttempt('graded');

        expect(await repository.markAttemptResultSeen(trainerId, owner.id)).toBe(1);
        expect((await attemptRow()).resultSeenAt).not.toBeNull();
    });

    it('keeps the first stamp when the result is opened again', async () => {
        const firstSeenAt = new Date('2026-12-28T11:00:00.000Z');
        await seedAttempt('graded', firstSeenAt);

        expect(await repository.markAttemptResultSeen(trainerId, owner.id)).toBe(0);
        expect((await attemptRow()).resultSeenAt).toEqual(firstSeenAt);
    });

    it('does not stamp a submit that is still grading', async () => {
        await seedAttempt('grading');

        expect(await repository.markAttemptResultSeen(trainerId, owner.id)).toBe(0);
        expect((await attemptRow()).resultSeenAt).toBeNull();
    });

    it('does not stamp a trainer of another user', async () => {
        await seedAttempt('graded');

        expect(await repository.markAttemptResultSeen(trainerId, stranger.id)).toBe(0);
        expect((await attemptRow()).resultSeenAt).toBeNull();
    });

    it('a new submit replaces the seen attempt and starts unseen', async () => {
        await seedAttempt('graded', new Date('2026-12-28T11:00:00.000Z'));

        await repository.recordAttemptSubmit({
            trainerId,
            userId: owner.id,
            kind: 'fill-in-blank',
            submittedAt: new Date('2026-12-28T12:00:00.000Z'),
            countsAsAttempt: true,
            answersSnapshot: {},
        });

        expect((await attemptRow()).resultSeenAt).toBeNull();
    });
});
