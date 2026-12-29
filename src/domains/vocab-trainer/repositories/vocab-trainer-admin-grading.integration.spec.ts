import { PrismaService } from '@/shared/services/prisma.service';
import { randomUUID } from 'crypto';
import { VocabTrainerRepository } from './vocab-trainer.repository';

// Runs against a real Postgres:
//   FSRS_TEST_DATABASE_URL=postgresql://admin:admin@localhost:5433/vocab_fsrs_test?schema=public pnpm test vocab-trainer-admin-grading.integration
const databaseUrl = process.env.FSRS_TEST_DATABASE_URL;
const describeWithDb = databaseUrl ? describe : describe.skip;

const SPEC_EMAIL = 'admin-grading-spec';
const SUBMITTED_AT = new Date('2026-11-23T10:00:00.000Z');
const NEW_SUBMIT_AT = new Date('2026-11-23T11:00:00.000Z');
const FLAG = { reason: 'The answer key is wrong', flaggedByUserId: 'admin-1', flaggedAt: new Date('2026-11-24T09:00:00.000Z') };

describeWithDb('Admin grading flag and regrade claim (real Postgres)', () => {
    let prisma: PrismaService;
    let repository: VocabTrainerRepository;
    let owner: { id: string };
    let trainerId: string;

    const attemptRow = async () => prisma.vocabTrainerAttempt.findUniqueOrThrow({ where: { trainerId } });
    const recordSubmit = async (gradingStatus: string) =>
        prisma.vocabTrainerAttempt.create({
            data: { trainerId, userId: owner.id, kind: 'fill-in-blank', submittedAt: SUBMITTED_AT, countsAsAttempt: true, gradingStatus, regradeCount: 0, answersSnapshot: {} },
        });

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
        owner = await prisma.user.create({ data: { email: `${SPEC_EMAIL}-${randomUUID()}@example.com`, firstName: 'Ada', lastName: 'Lovelace', role: 'MEMBER' } });
        const trainer = await prisma.vocabTrainer.create({
            data: { name: 'Fill in', status: 'PENDING', questionType: 'FILL_IN_THE_BLANK', reminderRepeat: 0, reminderMaxRepeat: 6, reminderSpacingDays: 2, userId: owner.id },
        });
        trainerId = trainer.id;
    });

    test('flags only a graded fill-in-blank submit of this user, and a second flag clears an earlier admin regrade', async () => {
        // Arrange: a submit still being graded cannot be flagged
        await recordSubmit('grading');

        // Act + Assert
        expect(await repository.flagAttemptGrading(trainerId, owner.id, FLAG)).toBe(0);
        expect((await attemptRow()).gradingFlaggedAt).toBeNull();

        // Arrange: once graded, another user cannot flag it, the owner can
        await prisma.vocabTrainerAttempt.update({ where: { trainerId }, data: { gradingStatus: 'graded' } });
        expect(await repository.flagAttemptGrading(trainerId, 'someone-else', FLAG)).toBe(0);
        expect(await repository.flagAttemptGrading(trainerId, owner.id, FLAG)).toBe(1);
        expect(await attemptRow()).toMatchObject({ gradingFlagReason: FLAG.reason, gradingFlaggedByUserId: FLAG.flaggedByUserId, gradingAdminRegradedAt: null });

        // Arrange: a regrade was used for this flag; flagging again starts a new one
        await prisma.vocabTrainerAttempt.update({ where: { trainerId }, data: { gradingAdminRegradedAt: new Date() } });

        // Act
        expect(await repository.flagAttemptGrading(trainerId, owner.id, { ...FLAG, reason: 'Still wrong' })).toBe(1);

        // Assert
        expect(await attemptRow()).toMatchObject({ gradingFlagReason: 'Still wrong', gradingAdminRegradedAt: null });
    });

    test('the admin regrade claim takes a flagged graded submit once, and a rollback gives it back', async () => {
        // Arrange
        await recordSubmit('graded');

        // Act + Assert: not flagged, so no claim
        expect(await repository.claimAttemptAdminRegrade(trainerId, owner.id)).toBeNull();

        // Arrange
        await repository.flagAttemptGrading(trainerId, owner.id, FLAG);

        // Act: the first claim takes it
        const claimed = await repository.claimAttemptAdminRegrade(trainerId, owner.id);

        // Assert
        expect(claimed).not.toBeNull();
        expect(await attemptRow()).toMatchObject({ gradingStatus: 'grading' });
        expect((await attemptRow()).gradingAdminRegradedAt).not.toBeNull();

        // Act + Assert: a second claim for the same flag is refused
        expect(await repository.claimAttemptAdminRegrade(trainerId, owner.id)).toBeNull();

        // Act: the job could not be queued, so the submit goes back as it was
        await claimed?.rollback();

        // Assert
        expect(await attemptRow()).toMatchObject({ gradingStatus: 'graded', gradingAdminRegradedAt: null });
    });

    test('the admin regrade claim refuses a flagged submit that is not graded', async () => {
        await recordSubmit('grading_failed');
        await repository.flagAttemptGrading(trainerId, owner.id, FLAG);

        expect(await repository.claimAttemptAdminRegrade(trainerId, owner.id)).toBeNull();
        expect(await attemptRow()).toMatchObject({ gradingStatus: 'grading_failed', gradingAdminRegradedAt: null });
    });

    test('a new submit starts with no flag and no admin regrade', async () => {
        // Arrange
        await recordSubmit('graded');
        await repository.flagAttemptGrading(trainerId, owner.id, FLAG);
        await repository.claimAttemptAdminRegrade(trainerId, owner.id);

        // Act
        await repository.recordAttemptSubmit({
            trainerId,
            userId: owner.id,
            kind: 'fill-in-blank',
            submittedAt: NEW_SUBMIT_AT,
            countsAsAttempt: true,
            answersSnapshot: {},
        });

        // Assert
        expect(await attemptRow()).toMatchObject({
            gradingStatus: 'grading',
            gradingFlaggedAt: null,
            gradingFlagReason: null,
            gradingFlaggedByUserId: null,
            gradingAdminRegradedAt: null,
        });
    });
});
