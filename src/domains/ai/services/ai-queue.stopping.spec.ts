import { AiConflictException } from '../exceptions';
import { forwardingDispatcher } from '../testing/ai-dispatcher-test-kit';
import { AiQueueService } from './ai-queue.service';

/** A job of this user and trainer that holds the lock. Its processor may still be running. */
const holdingJob = (overrides: Record<string, unknown> = {}) => ({
    jobId: 'holding-job',
    lockToken: 'tok',
    queueName: 'fill-in-blank-evaluation',
    trainerId: 't1',
    jobType: 'fill-in-blank',
    userId: 'u1',
    createdAt: '2026-01-01T00:00:00.000Z',
    attempt: 0,
    ...overrides,
});

/** A queue service over fake locks and producers. `cancelled` is the set of job ids the dispatcher reports as cancelled. */
const build = (options: { cancelled?: string[]; pending?: boolean } = {}) => {
    const cancelled = new Set(options.cancelled ?? []);
    const fillInBlankProducer = { evaluateAnswers: jest.fn().mockResolvedValue({ jobId: 'new-job' }), getJob: jest.fn() };
    const lock = {
        acquireOrGetActive: jest.fn(),
        getActiveJob: jest.fn().mockResolvedValue(null),
        getActiveJobsForTrainer: jest.fn().mockResolvedValue([]),
        releaseIfOwned: jest.fn(),
        toResponse: jest.fn((job: Record<string, unknown>) => ({ jobId: job.jobId, trainerId: job.trainerId, jobType: job.jobType, queueName: job.queueName })),
    };
    const dispatcher = forwardingDispatcher(async (job) => {
        await fillInBlankProducer.evaluateAnswers(job.data as never, { jobId: job.jobId });
    });
    dispatcher.isCancelled = jest.fn(async (jobId: string) => Promise.resolve(cancelled.has(jobId)));
    dispatcher.findPendingJob = jest.fn().mockResolvedValue(options.pending ? { jobId: 'holding-job' } : null);
    dispatcher.isGenerationFailed = jest.fn().mockResolvedValue(false);
    dispatcher.estimateWaitSeconds = jest.fn().mockResolvedValue(0);

    const service = new AiQueueService(
        { getJob: jest.fn() } as never,
        { getJob: jest.fn() } as never,
        { getJob: jest.fn() } as never,
        fillInBlankProducer as never,
        lock as never,
        { getJob: jest.fn().mockResolvedValue(undefined) } as never,
        dispatcher,
    );

    return { service, lock, fillInBlankProducer };
};

const fibParams = {
    vocabTrainerId: 't1',
    userId: 'u1',
    jobType: 'fill-in-blank',
    queueName: 'fill-in-blank-evaluation',
    decideAttempt: jest.fn().mockResolvedValue({ countsAsAttempt: true, submittedAt: '2026-11-23T10:00:00.000Z' }),
    recordAttempt: jest.fn().mockResolvedValue(jest.fn().mockResolvedValue(undefined)),
    evaluations: [],
    answerSubmissions: [],
};

describe('AiQueueService while a cancelled job is still stopping', () => {
    test('a new submit is refused with 409 instead of joining the cancelled job that still holds the lock', async () => {
        // Arrange
        const { service, lock, fillInBlankProducer } = build({ cancelled: ['holding-job'] });
        lock.acquireOrGetActive.mockResolvedValue({ acquired: false, activeJob: holdingJob() });

        // Act + Assert
        await expect(service.queueFillInBlankEvaluation(fibParams as never)).rejects.toBeInstanceOf(AiConflictException);
        expect(fillInBlankProducer.evaluateAnswers).not.toHaveBeenCalled();
    });

    test('a submit still re-attaches to a running job that is not cancelled', async () => {
        // Arrange
        const { service, lock, fillInBlankProducer } = build({ cancelled: [] });
        lock.acquireOrGetActive.mockResolvedValue({ acquired: false, activeJob: holdingJob() });

        // Act
        const result = await service.queueFillInBlankEvaluation(fibParams as never);

        // Assert
        expect(result.jobId).toBe('holding-job');
        expect(fillInBlankProducer.evaluateAnswers).not.toHaveBeenCalled();
    });

    test('the trainer list reports a cancelled running job as stopping, with no progress', async () => {
        // Arrange
        const { service, lock } = build({ cancelled: ['holding-job'] });
        lock.getActiveJobsForTrainer.mockResolvedValue([holdingJob({ progress: { done: 1, total: 3 } })]);

        // Act
        const states = await service.getQueueStatesForTrainers('u1', ['t1']);

        // Assert
        expect(states.get('t1')).toEqual({ state: 'stopping' });
    });

    test('the trainer list reports a running job that is not cancelled as running', async () => {
        // Arrange
        const { service, lock } = build({ cancelled: [] });
        lock.getActiveJobsForTrainer.mockResolvedValue([holdingJob({ progress: { done: 1, total: 3 } })]);

        // Act
        const states = await service.getQueueStatesForTrainers('u1', ['t1']);

        // Assert
        expect(states.get('t1')).toMatchObject({ state: 'running' });
    });
});
