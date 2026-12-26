import { RedisKeyManager, RedisPrefix } from '@/shared';
import { VocabTrainerJobLockService } from './vocab-trainer-job-lock.service';

const TRAINER_ID = 'trainer-1';
const JOB_ID = 'job-1';
const TOKEN = 'token-1';

const trainerKey = RedisKeyManager.generateKey(RedisPrefix.LOCK, 'vocab-trainer', 'trainer', TRAINER_ID, 'multiple-choice');
const scope = { trainerId: TRAINER_ID, jobType: 'multiple-choice' as const };

const lockPayload = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
        jobId: JOB_ID,
        lockToken: TOKEN,
        queueName: 'multiple-choice-generation',
        trainerId: TRAINER_ID,
        jobType: 'multiple-choice',
        userId: 'user-1',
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

    test('is false when the token does not match', async () => {
        // Arrange
        const { service } = build({ [trainerKey]: lockPayload({ lockToken: 'other' }) });

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });

    test('is false when no lock is held', async () => {
        // Arrange
        const { service } = build({});

        // Act + Assert
        expect(await service.isOwner(scope, JOB_ID, TOKEN)).toBe(false);
    });
});

describe('VocabTrainerJobLockService.refreshLock', () => {
    test('renews the trainer lock when the token matches', async () => {
        // Arrange
        const { service, client } = build({ [trainerKey]: lockPayload() });

        // Act
        const refreshed = await service.refreshLock(scope, TOKEN, 1, { done: 1, total: 3 });

        // Assert
        expect(refreshed).toBe(true);
        expect(client.eval).toHaveBeenCalledWith(expect.any(String), 1, trainerKey, TOKEN, expect.any(String), '1', '{"done":1,"total":3}');
    });

    test('does not renew a lock with another token', async () => {
        // Arrange
        const { service } = build({ [trainerKey]: lockPayload() });

        // Act + Assert
        expect(await service.refreshLock(scope, 'other-token', 1)).toBe(false);
    });
});

describe('VocabTrainerJobLockService.renewIfOwned', () => {
    test('extends the trainer lock of a job that waits in the queue', async () => {
        // Arrange
        const { service, client } = build({ [trainerKey]: lockPayload() });

        // Act
        const renewed = await service.renewIfOwned(scope, JOB_ID);

        // Assert
        expect(renewed).toBe(true);
        expect(client.expire).toHaveBeenCalledWith(trainerKey, expect.any(Number));
    });

    test('does not extend a lock that belongs to another job', async () => {
        // Arrange
        const { service, client } = build({ [trainerKey]: lockPayload({ jobId: 'other-job' }) });

        // Act + Assert
        expect(await service.renewIfOwned(scope, JOB_ID)).toBe(false);
        expect(client.expire).not.toHaveBeenCalled();
    });
});
