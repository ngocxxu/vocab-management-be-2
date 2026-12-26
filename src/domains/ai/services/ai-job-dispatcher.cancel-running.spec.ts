import type { PendingJob } from './ai-job-dispatcher.service';
import { createDispatcherForTest } from '../testing/ai-dispatcher-test-kit';
import { ADMIT_SCRIPT } from './ai-dispatch.scripts';

const runningJob = (overrides: Partial<PendingJob> = {}): PendingJob =>
    ({
        jobId: 'j1',
        userId: 'u1',
        trainerId: 't1',
        jobType: 'audio',
        queueName: 'audio-evaluation',
        lockToken: 'tok',
        data: {},
        queuedAt: new Date(0).toISOString(),
        ...overrides,
    }) as PendingJob;

/** A dispatcher whose Redis reports `job` as the user's running job. Nothing else is queued. */
const setupRunning = (job: PendingJob = runningJob()) => {
    const redis = {
        eval: jest.fn(async (script: string) => {
            await Promise.resolve();
            return script === ADMIT_SCRIPT ? null : 0;
        }),
        get: jest.fn().mockResolvedValue(JSON.stringify(job)),
        set: jest.fn().mockResolvedValue('OK'),
        exists: jest.fn().mockResolvedValue(0),
        scan: jest.fn().mockResolvedValue(['0', []]),
        del: jest.fn().mockResolvedValue(0),
    };
    const lock = { releaseIfOwned: jest.fn().mockResolvedValue(undefined) };
    const notifications = { emitTrainerJobChanged: jest.fn() };
    const audioEvaluationProducer = { getJob: jest.fn().mockResolvedValue(undefined) };
    const dispatcher = createDispatcherForTest({
        redis: redis as never,
        lock: lock as never,
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
        producers: {
            audioEvaluationProducer,
            multipleChoiceProducer: {},
            fillInBlankChoiceProducer: {},
            fillInBlankProducer: {},
            dialogueProducer: {},
        },
        notifications,
    });

    return { dispatcher, lock, notifications };
};

const statesOf = (notifications: { emitTrainerJobChanged: jest.Mock }): string[] =>
    notifications.emitTrainerJobChanged.mock.calls.map(([, payload]) => (payload as { state: string }).state);

describe('AiJobDispatcherService cancels a running job without freeing its lock', () => {
    test('cancelling a running job keeps the trainer lock and announces stopping, not ended', async () => {
        // Arrange
        const { dispatcher, lock, notifications } = setupRunning();

        // Act
        const result = await dispatcher.cancel('u1', 't1', 'j1');

        // Assert
        expect(result).toMatchObject({ outcome: 'running', jobType: 'audio' });
        expect(lock.releaseIfOwned).not.toHaveBeenCalled();
        expect(statesOf(notifications)).toEqual(['stopping']);
    });

    test('the lock is freed only when the processor finishes the cancelled job', async () => {
        // Arrange
        const job = runningJob();
        const { dispatcher, lock, notifications } = setupRunning(job);
        await dispatcher.cancel('u1', 't1', 'j1');

        // Act
        await dispatcher.finishJob(job as never);

        // Assert
        expect(lock.releaseIfOwned).toHaveBeenCalledWith({ trainerId: 't1', jobType: 'audio' }, 'tok');
        expect(statesOf(notifications)).toEqual(['stopping', 'ended']);
    });

    test('a cancel for a job that is not the running one finds nothing and changes nothing', async () => {
        // Arrange
        const { dispatcher, lock, notifications } = setupRunning();

        // Act
        const result = await dispatcher.cancel('u1', 't1', 'other-job');

        // Assert
        expect(result).toEqual({ outcome: 'unknown' });
        expect(lock.releaseIfOwned).not.toHaveBeenCalled();
        expect(notifications.emitTrainerJobChanged).not.toHaveBeenCalled();
    });
});
