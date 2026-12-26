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

/**
 * Fake Redis that holds the given values by key. `eval` acts like the refresh script for a key whose token matches (1) or not (0).
 * `expire` answers 1 for a key that is held.
 */
function build(stored: Record<string, string>) {
    const client = {
        get: jest.fn(async (key: string) => Promise.resolve(stored[key] ?? null)),
        eval: jest.fn(async (_script: string, _keys: number, key: string, token: string) => {
            const raw = stored[key];
            return Promise.resolve(raw && (JSON.parse(raw) as { lockToken: string }).lockToken === token ? 1 : 0);
        }),
        expire: jest.fn(async (key: string) => Promise.resolve(stored[key] ? 1 : 0)),
    };
    const logger = { error: jest.fn() };
    const service = new VocabTrainerJobLockService({ client } as never, logger as never);
    return { service, client };
}

describe('VocabTrainerJobLockService.isOwner', () => {
    const scope = { trainerId: TRAINER_ID, jobType: 'multiple-choice' as const, userId: USER_ID };

    test('is true when the trainer lock holds this job and token', async () => {
        // Arrange
        const { service } = build({ [trainerKey]: lockPayload() });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(true);
    });

    test('is false when the trainer lock belongs to another job', async () => {
        // Arrange
        const { service } = build({ [trainerKey]: lockPayload({ jobId: 'newer-job' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('honours the legacy user lock of a job queued before the switch', async () => {
        // Arrange: no trainer lock, the job still holds the old user-keyed lock
        const { service } = build({ [legacyKey]: lockPayload() });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(true);
    });

    test('rejects a legacy lock with another token', async () => {
        // Arrange
        const { service } = build({ [legacyKey]: lockPayload({ lockToken: 'other' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('rejects a legacy lock that belongs to another trainer', async () => {
        // Arrange
        const { service } = build({ [legacyKey]: lockPayload({ trainerId: 'other-trainer' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('does not read the legacy key when the scope has no user', async () => {
        // Arrange
        const { service } = build({ [legacyKey]: lockPayload() });

        // Act + Assert
        expect(await service.isOwner({ trainerId: TRAINER_ID, jobType: 'multiple-choice' }, JOB_ID, TOKEN)).toBe(false);
    });
});

describe('VocabTrainerJobLockService.refreshLock (legacy lock)', () => {
    const scope = { trainerId: TRAINER_ID, jobType: 'multiple-choice' as const, userId: USER_ID };

    test('renews the legacy lock of a job queued before the switch', async () => {
        // Arrange: no trainer lock, the user-keyed lock belongs to this job
        const { service, client } = build({ [legacyKey]: lockPayload() });

        // Act
        const refreshed = await service.refreshLock(scope, TOKEN, 1, { done: 1, total: 3 });

        // Assert
        expect(refreshed).toBe(true);
        expect(client.eval).toHaveBeenCalledWith(expect.any(String), 1, legacyKey, TOKEN, expect.any(String), '1', '{"done":1,"total":3}');
    });

    test('does not renew a legacy lock with another token', async () => {
        // Arrange
        const { service } = build({ [legacyKey]: lockPayload({ lockToken: 'other' }) });

        // Act + Assert
        expect(await service.refreshLock(scope, TOKEN, 1)).toBe(false);
    });

    test('does not try the legacy key when the scope has no user', async () => {
        // Arrange
        const { service, client } = build({ [legacyKey]: lockPayload() });

        // Act
        const refreshed = await service.refreshLock({ trainerId: TRAINER_ID, jobType: 'multiple-choice' }, TOKEN, 1);

        // Assert
        expect(refreshed).toBe(false);
        expect(client.eval).toHaveBeenCalledTimes(1);
    });
});

describe('VocabTrainerJobLockService.renewIfOwned (legacy lock)', () => {
    const scope = { trainerId: TRAINER_ID, jobType: 'multiple-choice' as const, userId: USER_ID };

    test('extends the legacy lock of a job that waits in the queue', async () => {
        // Arrange
        const { service, client } = build({ [legacyKey]: lockPayload() });

        // Act
        const renewed = await service.renewIfOwned(scope, JOB_ID);

        // Assert
        expect(renewed).toBe(true);
        expect(client.expire).toHaveBeenCalledWith(legacyKey, expect.any(Number));
    });

    test('does not extend a legacy lock that belongs to another job', async () => {
        // Arrange
        const { service, client } = build({ [legacyKey]: lockPayload({ jobId: 'other-job' }) });

        // Act + Assert
        expect(await service.renewIfOwned(scope, JOB_ID)).toBe(false);
        expect(client.expire).not.toHaveBeenCalled();
    });
});
