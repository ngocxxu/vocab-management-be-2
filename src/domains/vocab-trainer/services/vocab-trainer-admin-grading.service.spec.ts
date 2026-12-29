import { TrainerMode, User, UserRole } from '@prisma/client';
import { VocabTrainerBadRequestException, VocabTrainerConflictException, VocabTrainerNotFoundException } from '../exceptions';
import { VocabTrainerAdminGradingService } from './vocab-trainer-admin-grading.service';

const OWNER_ID = 'owner-1';
const TRAINER_ID = 'trainer-1';
const SUBMITTED_AT = new Date('2026-12-01T10:00:00.000Z');
const admin = { id: 'admin-1', role: UserRole.ADMIN } as User;

const trainer = { id: TRAINER_ID, userId: OWNER_ID, mode: TrainerMode.CLASSIC };
const unflagged = { gradingFlaggedAt: null, gradingFlagReason: null, gradingFlaggedByUserId: null, gradingAdminRegradedAt: null };
const flagged = { gradingFlaggedAt: new Date('2026-12-02T09:00:00.000Z'), gradingFlagReason: 'The answer key is wrong', gradingFlaggedByUserId: admin.id };

const submit = (overrides: Record<string, unknown> = {}) => ({
    trainerId: TRAINER_ID,
    userId: OWNER_ID,
    kind: 'fill-in-blank',
    submittedAt: SUBMITTED_AT,
    countsAsAttempt: true,
    gradingStatus: 'graded',
    regradeCount: 0,
    resultSeenAt: null,
    answersSnapshot: { locale: 'en', evaluations: [], answerSubmissions: [] },
    ...unflagged,
    ...overrides,
});

describe('VocabTrainerAdminGradingService', () => {
    let repository: { findById: jest.Mock; findAttemptByTrainerId: jest.Mock; flagAttemptGrading: jest.Mock; claimAttemptAdminRegrade: jest.Mock };
    let aiService: { queueRegrade: jest.Mock };
    let service: VocabTrainerAdminGradingService;

    beforeEach(() => {
        jest.clearAllMocks();
        repository = {
            findById: jest.fn().mockResolvedValue(trainer),
            findAttemptByTrainerId: jest.fn(),
            flagAttemptGrading: jest.fn(),
            claimAttemptAdminRegrade: jest.fn(),
        };
        aiService = { queueRegrade: jest.fn() };
        service = new VocabTrainerAdminGradingService(repository as never, aiService as never);
    });

    describe('state', () => {
        test("the state of the latest submit is read for this user's trainer", async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit(flagged));

            const state = await service.getState(OWNER_ID, TRAINER_ID);

            expect(repository.findById).toHaveBeenCalledWith(TRAINER_ID, OWNER_ID);
            expect(state).toMatchObject({ trainerId: TRAINER_ID, gradingStatus: 'graded', flagReason: 'The answer key is wrong', adminRegradedAt: null });
        });
    });

    describe('flag', () => {
        test("a trainer that is not this user's is not found, and nothing is written", async () => {
            // Arrange
            repository.findById.mockResolvedValue(null);

            // Act + Assert
            await expect(service.flag(admin, OWNER_ID, TRAINER_ID, { reason: 'Wrong' })).rejects.toBeInstanceOf(VocabTrainerNotFoundException);
            expect(repository.flagAttemptGrading).not.toHaveBeenCalled();
        });

        test('an audio submit cannot be flagged', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit({ kind: 'audio' }));

            await expect(service.flag(admin, OWNER_ID, TRAINER_ID, { reason: 'Wrong' })).rejects.toBeInstanceOf(VocabTrainerBadRequestException);
            expect(repository.flagAttemptGrading).not.toHaveBeenCalled();
        });

        test('a submit whose grading did not finish cannot be flagged: there is no result to be wrong', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit({ gradingStatus: 'grading_failed' }));

            await expect(service.flag(admin, OWNER_ID, TRAINER_ID, { reason: 'Wrong' })).rejects.toBeInstanceOf(VocabTrainerConflictException);
            expect(repository.flagAttemptGrading).not.toHaveBeenCalled();
        });

        test('a trainer with no AI-graded submit cannot be flagged', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(null);

            await expect(service.flag(admin, OWNER_ID, TRAINER_ID, { reason: 'Wrong' })).rejects.toBeInstanceOf(VocabTrainerConflictException);
        });

        test('a graded submit is flagged with its reason and the admin who flagged it', async () => {
            // Arrange
            repository.findAttemptByTrainerId.mockResolvedValue(submit());
            repository.flagAttemptGrading.mockResolvedValue(1);

            // Act
            const state = await service.flag(admin, OWNER_ID, TRAINER_ID, { reason: 'The answer key is wrong' });

            // Assert: the write is scoped to the owner and carries the admin
            expect(repository.flagAttemptGrading).toHaveBeenCalledWith(TRAINER_ID, OWNER_ID, {
                reason: 'The answer key is wrong',
                flaggedByUserId: admin.id,
                flaggedAt: expect.any(Date),
            });
            expect(state).toMatchObject({
                trainerId: TRAINER_ID,
                gradingStatus: 'graded',
                flagReason: 'The answer key is wrong',
                flaggedByUserId: admin.id,
                adminRegradedAt: null,
            });
            expect(state.flaggedAt).toBeInstanceOf(Date);
        });

        test('a flag that lost a race to a new submit is a conflict', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit());
            repository.flagAttemptGrading.mockResolvedValue(0);

            await expect(service.flag(admin, OWNER_ID, TRAINER_ID, { reason: 'Wrong' })).rejects.toBeInstanceOf(VocabTrainerConflictException);
        });
    });

    describe('regrade', () => {
        test('an FSRS trainer has no exam to regrade', async () => {
            repository.findById.mockResolvedValue({ ...trainer, mode: TrainerMode.FSRS });

            await expect(service.regrade(OWNER_ID, TRAINER_ID)).rejects.toBeInstanceOf(VocabTrainerBadRequestException);
            expect(aiService.queueRegrade).not.toHaveBeenCalled();
        });

        test('an unflagged submit cannot be regraded, and nothing is queued', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit(unflagged));

            await expect(service.regrade(OWNER_ID, TRAINER_ID)).rejects.toBeInstanceOf(VocabTrainerConflictException);
            expect(aiService.queueRegrade).not.toHaveBeenCalled();
        });

        test('a flag whose regrade was already used cannot be regraded again', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit({ ...flagged, gradingAdminRegradedAt: new Date() }));

            await expect(service.regrade(OWNER_ID, TRAINER_ID)).rejects.toBeInstanceOf(VocabTrainerConflictException);
            expect(aiService.queueRegrade).not.toHaveBeenCalled();
        });

        test('a submit that is not graded now cannot be regraded', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit({ ...flagged, gradingStatus: 'grading' }));

            await expect(service.regrade(OWNER_ID, TRAINER_ID)).rejects.toBeInstanceOf(VocabTrainerConflictException);
            expect(aiService.queueRegrade).not.toHaveBeenCalled();
        });

        test('an audio submit cannot be regraded by an admin', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit({ ...flagged, kind: 'audio' }));

            await expect(service.regrade(OWNER_ID, TRAINER_ID)).rejects.toBeInstanceOf(VocabTrainerBadRequestException);
            expect(aiService.queueRegrade).not.toHaveBeenCalled();
        });

        test('queues an admin regrade that carries the stored submit and the admin flag', async () => {
            // Arrange
            repository.findAttemptByTrainerId.mockResolvedValue(submit(flagged));
            repository.claimAttemptAdminRegrade.mockResolvedValue({ attempt: submit(flagged), rollback: jest.fn() });
            aiService.queueRegrade.mockResolvedValue({ jobId: 'job-1' });

            // Act
            const state = await service.regrade(OWNER_ID, TRAINER_ID);

            // Assert: the queue call is scoped to the owner and the fill-in-blank evaluation queue
            const params = aiService.queueRegrade.mock.calls[0][0] as { claim: () => Promise<{ payload: unknown }> };
            expect(params).toMatchObject({ userId: OWNER_ID, vocabTrainerId: TRAINER_ID, jobType: 'fill-in-blank', queueName: 'fill-in-blank-evaluation' });

            // Assert: the job payload is rebuilt from the stored submit, and it is marked as an admin regrade
            const claimed = await params.claim();
            expect(claimed.payload).toMatchObject({ adminRegrade: true, vocabTrainerId: TRAINER_ID, userId: OWNER_ID, countsAsAttempt: true, locale: 'en' });
            expect(repository.claimAttemptAdminRegrade).toHaveBeenCalledWith(TRAINER_ID, OWNER_ID);
            expect(state).toMatchObject({ trainerId: TRAINER_ID, jobId: 'job-1' });
        });

        test('a claim that loses the race is a conflict', async () => {
            repository.findAttemptByTrainerId.mockResolvedValue(submit(flagged));
            repository.claimAttemptAdminRegrade.mockResolvedValue(null);
            aiService.queueRegrade.mockResolvedValue({ jobId: 'job-1' });

            await service.regrade(OWNER_ID, TRAINER_ID);
            const params = aiService.queueRegrade.mock.calls[0][0] as { claim: () => Promise<{ payload: unknown }> };

            await expect(params.claim()).rejects.toBeInstanceOf(VocabTrainerConflictException);
        });

        test('a regrade that would complete the trainer if it passes is refused before any job is queued', async () => {
            // Arrange: a failed trainer one Pass short of the maximum. A flip to right from this regrade would complete it.
            repository.findById.mockResolvedValue({ ...trainer, status: 'FAILED', reminderRepeat: 5, reminderMaxRepeat: 6 });
            repository.findAttemptByTrainerId.mockResolvedValue(submit({ ...flagged, countsAsAttempt: true }));

            // Act + Assert
            await expect(service.regrade(OWNER_ID, TRAINER_ID)).rejects.toBeInstanceOf(VocabTrainerConflictException);
            expect(aiService.queueRegrade).not.toHaveBeenCalled();
        });

        test('a regrade that cannot complete the trainer is queued', async () => {
            // Arrange
            repository.findById.mockResolvedValue({ ...trainer, status: 'FAILED', reminderRepeat: 2, reminderMaxRepeat: 6 });
            repository.findAttemptByTrainerId.mockResolvedValue(submit(flagged));
            repository.claimAttemptAdminRegrade.mockResolvedValue({ attempt: submit(flagged), rollback: jest.fn() });
            aiService.queueRegrade.mockResolvedValue({ jobId: 'job-1' });

            // Act
            const state = await service.regrade(OWNER_ID, TRAINER_ID);

            // Assert
            expect(aiService.queueRegrade).toHaveBeenCalledTimes(1);
            expect(state).toMatchObject({ jobId: 'job-1' });
        });

        test('a submit that did not count is queued even when the trainer is one Pass short, because no Pass can be added', async () => {
            // Arrange
            const uncounted = submit({ ...flagged, countsAsAttempt: false });
            repository.findById.mockResolvedValue({ ...trainer, status: 'FAILED', reminderRepeat: 5, reminderMaxRepeat: 6 });
            repository.findAttemptByTrainerId.mockResolvedValue(uncounted);
            repository.claimAttemptAdminRegrade.mockResolvedValue({ attempt: uncounted, rollback: jest.fn() });
            aiService.queueRegrade.mockResolvedValue({ jobId: 'job-2' });

            // Act
            await service.regrade(OWNER_ID, TRAINER_ID);

            // Assert
            expect(aiService.queueRegrade).toHaveBeenCalledTimes(1);
        });
    });
});
