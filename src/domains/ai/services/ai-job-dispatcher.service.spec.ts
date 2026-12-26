import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { clearDispatcherState, createDispatcherForTest } from '../testing/ai-dispatcher-test-kit';
import { AiJobDispatcherService } from './ai-job-dispatcher.service';
import { VocabTrainerJobLockService } from './vocab-trainer-job-lock.service';

/** Runs only when REDIS_TEST_URL points at a Redis that can be cleared (`ai:*` keys are deleted before each test). */
const redisUrl = process.env.REDIS_TEST_URL;
const describeWithRedis = redisUrl ? describe : describe.skip;

describeWithRedis('AiJobDispatcherService (real Redis)', () => {
    let redis: Redis;
    let lock: VocabTrainerJobLockService;
    let dispatcher: AiJobDispatcherService;
    let audioProducer: { queueAudioEvaluation: jest.Mock };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), log: jest.fn() };

    /** Takes the trainer's lock, as the queue service does, then hands the job to the dispatcher. */
    const enter = async (userId: string, trainerId: string) => {
        const jobId = randomUUID();
        const acquired = await lock.acquireOrGetActive(userId, trainerId, 'audio-evaluation', 'audio', jobId);
        if (!acquired.acquired) {
            throw new Error('the spec could not take the job lock');
        }

        const { lockToken } = acquired.job;
        await dispatcher.submit({
            jobId,
            userId,
            trainerId,
            jobType: 'audio',
            queueName: 'audio-evaluation',
            lockToken,
            estimatedCalls: 1,
            data: { vocabTrainerId: trainerId, userId, jobType: 'audio', queueName: 'audio-evaluation', jobId, lockToken },
        });

        return { jobId, lockToken, userId, trainerId };
    };

    const admittedJobIds = (): string[] => audioProducer.queueAudioEvaluation.mock.calls.map((call) => (call[0] as { jobId: string }).jobId);

    beforeAll(() => {
        redis = new Redis(redisUrl as string);
    });

    afterAll(async () => {
        await clearDispatcherState(redis);
        redis.disconnect();
    });

    beforeEach(async () => {
        await clearDispatcherState(redis);
        jest.clearAllMocks();
        lock = new VocabTrainerJobLockService({ client: redis } as never, logger as never);
        audioProducer = { queueAudioEvaluation: jest.fn().mockResolvedValue({ jobId: 'bull' }) };
        dispatcher = createDispatcherForTest({
            redis,
            lock,
            logger: logger as never,
            producers: { audioEvaluationProducer: audioProducer, multipleChoiceProducer: {}, fillInBlankChoiceProducer: {}, fillInBlankProducer: {}, dialogueProducer: {} },
        });
    });

    test('a user has at most one job admitted: the second job waits in the pending list', async () => {
        // Arrange
        const user = randomUUID();

        // Act
        const first = await enter(user, randomUUID());
        const second = await enter(user, randomUUID());

        // Assert
        expect(admittedJobIds()).toEqual([first.jobId]);
        expect(await dispatcher.findPendingJob(user, second.trainerId, second.jobId)).not.toBeNull();
    });

    test('finishing the running job admits the next job of the same user', async () => {
        // Arrange
        const user = randomUUID();
        const first = await enter(user, randomUUID());
        const second = await enter(user, randomUUID());

        // Act
        await dispatcher.finishJob({ ...first, jobType: 'audio' });

        // Assert
        expect(admittedJobIds()).toEqual([first.jobId, second.jobId]);
    });

    test('a second user is admitted while the first user still has a job waiting', async () => {
        // Arrange
        const firstUser = randomUUID();
        const secondUser = randomUUID();
        await enter(firstUser, randomUUID());
        await enter(firstUser, randomUUID());

        // Act
        const other = await enter(secondUser, randomUUID());

        // Assert
        expect(admittedJobIds()).toContain(other.jobId);
        expect(admittedJobIds()).toHaveLength(2);
    });

    test('at most 4 jobs run at once across users; the fifth waits until a slot frees', async () => {
        // Arrange
        const jobs = [];
        for (let i = 0; i < 5; i += 1) {
            jobs.push(await enter(randomUUID(), randomUUID()));
        }

        // Act & Assert
        expect(admittedJobIds()).toHaveLength(4);
        expect(admittedJobIds()).not.toContain(jobs[4].jobId);

        await dispatcher.finishJob({ ...jobs[0], jobType: 'audio' });

        expect(admittedJobIds()).toHaveLength(5);
        expect(admittedJobIds()).toContain(jobs[4].jobId);
    });

    test('cancelling a queued job removes it and releases its trainer lock', async () => {
        // Arrange
        const user = randomUUID();
        await enter(user, randomUUID());
        const queued = await enter(user, randomUUID());

        // Act
        const result = await dispatcher.cancel(user, queued.trainerId, queued.jobId);

        // Assert
        expect(result).toMatchObject({ outcome: 'queued', jobType: 'audio' });
        expect(await dispatcher.findPendingJob(user, queued.trainerId, queued.jobId)).toBeNull();
        expect(await lock.getActiveJob({ trainerId: queued.trainerId, jobType: 'audio' })).toBeNull();
        expect(admittedJobIds()).not.toContain(queued.jobId);
    });

    test('a job that cannot reach Bull frees its slot and lock, and the submitter gets the error', async () => {
        // Arrange
        const user = randomUUID();
        const trainerId = randomUUID();
        const jobId = randomUUID();
        const acquired = await lock.acquireOrGetActive(user, trainerId, 'audio-evaluation', 'audio', jobId);
        if (!acquired.acquired) {
            throw new Error('the spec could not take the job lock');
        }
        audioProducer.queueAudioEvaluation.mockRejectedValueOnce(new Error('bull down'));

        // Act & Assert
        await expect(
            dispatcher.submit({
                jobId,
                userId: user,
                trainerId,
                jobType: 'audio',
                queueName: 'audio-evaluation',
                lockToken: acquired.job.lockToken,
                estimatedCalls: 1,
                data: { vocabTrainerId: trainerId, userId: user, jobId, lockToken: acquired.job.lockToken },
            }),
        ).rejects.toThrow('bull down');
        expect(await lock.getActiveJob({ trainerId, jobType: 'audio' })).toBeNull();

        // The slot is free again: the same user can submit.
        const retry = await enter(user, randomUUID());
        expect(admittedJobIds()).toContain(retry.jobId);
    });

    test('recover frees a running slot whose lock is gone and admits the waiting job', async () => {
        // Arrange
        const user = randomUUID();
        const running = await enter(user, randomUUID());
        const waiting = await enter(user, randomUUID());
        await lock.releaseIfOwned({ trainerId: running.trainerId, jobType: 'audio' }, running.lockToken);

        // Act
        await dispatcher.recover();

        // Assert
        expect(admittedJobIds()).toEqual([running.jobId, waiting.jobId]);
    });

    test('a failed generation mark is set and read per trainer', async () => {
        // Arrange
        const trainerId = randomUUID();

        // Act
        await dispatcher.markGenerationFailed(trainerId);

        // Assert
        expect(await dispatcher.isGenerationFailed(trainerId)).toBe(true);
        expect(await dispatcher.isGenerationFailed(randomUUID())).toBe(false);
    });

    test('a new submit clears the failed mark of its trainer', async () => {
        // Arrange
        const trainerId = randomUUID();
        await dispatcher.markGenerationFailed(trainerId);

        // Act
        await enter(randomUUID(), trainerId);

        // Assert
        expect(await dispatcher.isGenerationFailed(trainerId)).toBe(false);
    });
});
