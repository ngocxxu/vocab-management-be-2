import { RedisKeyManager, RedisPrefix } from '@/shared';
import { VocabTrainerJobLockService } from './vocab-trainer-job-lock.service';

const TRAINER_ID = 'trainer-1';
const USER_ID = 'user-1';
const JOB_ID = 'job-1';
const TOKEN = 'token-1';

const trainerKey = RedisKeyManager.generateKey(RedisPrefix.LOCK, 'vocab-trainer', 'trainer', TRAINER_ID, 'multiple-choice');
const legacyKey = RedisKeyManager.generateKey(RedisPrefix.LOCK, 'vocab-trainer', 'user', USER_ID);

const lockPayload = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
        jobId: JOB_ID,
        lockToken: TOKEN,
        queueName: 'multiple-choice-generation',
        trainerId: TRAINER_ID,
        jobType: 'multiple-choice',
        userId: USER_ID,
        createdAt: new Date().toISOString(),
        attempt: 0,
        ...overrides,
    });

/** Fake Redis that holds the given values by key. Only `get` is used by isOwner. */
function build(stored: Record<string, string>) {
    const redisService = { client: { get: jest.fn(async (key: string) => Promise.resolve(stored[key] ?? null)) } };
    const logger = { error: jest.fn() };
    return new VocabTrainerJobLockService(redisService as never, logger as never);
}

describe('VocabTrainerJobLockService.isOwner', () => {
    const scope = { trainerId: TRAINER_ID, jobType: 'multiple-choice' as const, userId: USER_ID };

    test('is true when the trainer lock holds this job and token', async () => {
        // Arrange
        const service = build({ [trainerKey]: lockPayload() });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(true);
    });

    test('is false when the trainer lock belongs to another job', async () => {
        // Arrange
        const service = build({ [trainerKey]: lockPayload({ jobId: 'newer-job' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('honours the legacy user lock of a job queued before the switch', async () => {
        // Arrange: no trainer lock, the job still holds the old user-keyed lock
        const service = build({ [legacyKey]: lockPayload() });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(true);
    });

    test('rejects a legacy lock with another token', async () => {
        // Arrange
        const service = build({ [legacyKey]: lockPayload({ lockToken: 'other' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('rejects a legacy lock that belongs to another trainer', async () => {
        // Arrange
        const service = build({ [legacyKey]: lockPayload({ trainerId: 'other-trainer' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('does not read the legacy key when the scope has no user', async () => {
        // Arrange
        const service = build({ [legacyKey]: lockPayload() });

        // Act + Assert
        expect(await service.isOwner({ trainerId: TRAINER_ID, jobType: 'multiple-choice' }, JOB_ID, TOKEN)).toBe(false);
    });
});
