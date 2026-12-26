import type { PendingJob } from './ai-job-dispatcher.service';
import { createDispatcherForTest } from '../testing/ai-dispatcher-test-kit';
import { ADMIT_SCRIPT } from './ai-dispatch.scripts';

const pendingJob = (overrides: Partial<PendingJob> = {}): PendingJob =>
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

/** A dispatcher over a fake Redis. `admitted` is handed out once by the admit script, as if a slot opened for it. */
const setup = (options: { admitted?: PendingJob | null; bullError?: Error } = {}) => {
    let nextAdmit = options.admitted ? JSON.stringify(options.admitted) : null;
    const redis = {
        del: jest.fn().mockResolvedValue(1),
        eval: jest.fn(async (script: string) => {
            await Promise.resolve();
            if (script === ADMIT_SCRIPT) {
                const raw = nextAdmit;
                nextAdmit = null;
                return raw;
            }
            return 0;
        }),
    };
    const lock = { releaseIfOwned: jest.fn().mockResolvedValue(undefined) };
    const notifications = { emitTrainerJobChanged: jest.fn() };
    const audioEvaluationProducer = {
        queueAudioEvaluation: options.bullError ? jest.fn().mockRejectedValue(options.bullError) : jest.fn().mockResolvedValue(undefined),
    };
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

    return { dispatcher, notifications };
};

/** The states announced, in order. */
const statesOf = (notifications: { emitTrainerJobChanged: jest.Mock }): string[] =>
    notifications.emitTrainerJobChanged.mock.calls.map(([, payload]) => (payload as { state: string }).state);

describe('AiJobDispatcherService announces job changes to the trainer list', () => {
    test('a submitted job is announced as queued, to its user, with its trainer and job type', async () => {
        // Arrange
        const { dispatcher, notifications } = setup();

        // Act
        await dispatcher.submit(pendingJob() as never);

        // Assert
        expect(notifications.emitTrainerJobChanged).toHaveBeenCalledWith('u1', { trainerId: 't1', jobType: 'audio', state: 'queued' });
    });

    test('an admitted job is announced as running once it reaches Bull, after queued', async () => {
        // Arrange
        const { dispatcher, notifications } = setup({ admitted: pendingJob() });

        // Act
        await dispatcher.submit(pendingJob() as never);

        // Assert
        expect(statesOf(notifications)).toEqual(['queued', 'running']);
    });

    test('a job that never reaches Bull is not announced as running', async () => {
        // Arrange
        const { dispatcher, notifications } = setup({ admitted: pendingJob(), bullError: new Error('bull down') });

        // Act
        await expect(dispatcher.submit(pendingJob() as never)).rejects.toThrow('bull down');

        // Assert
        expect(statesOf(notifications)).toEqual(['queued']);
    });

    test('a finished job is announced as ended to its user', async () => {
        // Arrange
        const { dispatcher, notifications } = setup();

        // Act
        await dispatcher.finishJob({ userId: 'u1', trainerId: 't1', jobType: 'audio', jobId: 'j1', lockToken: 'tok' } as never);

        // Assert
        expect(notifications.emitTrainerJobChanged).toHaveBeenCalledWith('u1', { trainerId: 't1', jobType: 'audio', state: 'ended' });
    });
});
