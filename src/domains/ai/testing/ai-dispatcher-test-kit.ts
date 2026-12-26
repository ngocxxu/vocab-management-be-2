import type { AiCallLogService } from '../services/ai-call-log.service';
import type { AiDispatchSettingsService } from '../services/ai-dispatch-settings.service';
import type { VocabTrainerJobLockService } from '../services/vocab-trainer-job-lock.service';
import type { LoggerService } from '@/shared';
import type { Redis } from 'ioredis';
import { AiJobDispatcherService, type DispatchJob } from '../services/ai-job-dispatcher.service';

/**
 * Test helper for integration specs. Builds a REAL AiJobDispatcherService over a real Redis client. The Bull producers
 * are the caller's mocks, so a spec sees what would have gone to Bull. Limits are the defaults (M 4, N 6, RPM 20).
 * Not used by production code. It must not reference jest globals, because tsc compiles this file.
 */
export function createDispatcherForTest(params: {
    redis: Redis;
    lock: VocabTrainerJobLockService;
    logger: LoggerService;
    producers: {
        audioEvaluationProducer: unknown;
        multipleChoiceProducer: unknown;
        fillInBlankChoiceProducer: unknown;
        fillInBlankProducer: unknown;
        dialogueProducer: unknown;
    };
    /** The gateway that tells the trainer list about job changes. Optional: specs that do not look at it get a no-op. */
    notifications?: { emitTrainerJobChanged: (userId: string, payload: unknown) => void };
}): AiJobDispatcherService {
    const settings = { read: async () => Promise.resolve({ maxRunning: 4, maxConcurrent: 6, maxPerMinute: 20 }) };
    const callLog = { recentOkLatencyAverageMs: async () => Promise.resolve(null) };
    const { producers } = params;

    return new AiJobDispatcherService(
        { client: params.redis } as never,
        params.lock,
        settings as unknown as AiDispatchSettingsService,
        callLog as unknown as AiCallLogService,
        params.logger,
        producers.audioEvaluationProducer as never,
        producers.multipleChoiceProducer as never,
        producers.fillInBlankChoiceProducer as never,
        producers.fillInBlankProducer as never,
        producers.dialogueProducer as never,
        (params.notifications ?? { emitTrainerJobChanged: () => undefined }) as never,
        // No database here: the lock wait and the guarded write run at once, with no transaction.
        {
            runSerializableWithRetry: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
            lockAndFindForUpdate: async () => Promise.resolve(null),
        } as never,
    );
}

/**
 * A dispatcher that does nothing: admits nothing, cancels nothing, and never throws. For specs that pass a dispatcher only
 * because the constructor needs one. Specs that test admission use `createDispatcherForTest` instead.
 */
export function noopDispatcher(): AiJobDispatcherService {
    const dispatcher = {
        submit: async () => Promise.resolve(),
        drain: async () => Promise.resolve(),
        finishJob: async () => Promise.resolve(),
        cancel: async () => Promise.resolve({ outcome: 'unknown' }),
        isCancelled: async () => Promise.resolve(false),
        throwIfCancelled: async () => Promise.resolve(),
        beginRun: () => new AbortController().signal,
        endRun: () => undefined,
        findPendingJob: async () => Promise.resolve(null),
        getRunningJob: async () => Promise.resolve(null),
        estimateWaitSeconds: async () => Promise.resolve(0),
        recover: async () => Promise.resolve(),
        markGenerationFailed: async () => Promise.resolve(),
        isGenerationFailed: async () => Promise.resolve(false),
        runGuardedWrite: async (_jobId: unknown, _trainerId: unknown, write: (tx: unknown) => Promise<unknown>) => write({}),
    };

    return dispatcher as unknown as AiJobDispatcherService;
}

/**
 * A dispatcher whose `submit` calls `route` at once, with no limits and no Redis. For unit specs that check what the queue
 * service hands to a producer. The route stands in for the Bull add that the real dispatcher makes.
 */
export function forwardingDispatcher(route: (job: DispatchJob) => Promise<unknown>): AiJobDispatcherService {
    return Object.assign(noopDispatcher(), {
        submit: async (job: DispatchJob): Promise<void> => {
            await route(job);
        },
    });
}

/**
 * A dispatcher whose `finishJob` releases the job's lock, as the real one does through `freeSlot`. Processors never release a
 * lock themselves, so a processor unit spec needs this to check that a finished job frees its lock. No Redis, no limits.
 */
export function lockReleasingDispatcher(lock: {
    releaseIfOwned: (scope: { trainerId: string; jobType: DispatchJob['jobType'] }, lockToken: string) => unknown;
}): AiJobDispatcherService {
    return Object.assign(noopDispatcher(), {
        finishJob: async (job: { trainerId: string; jobType: DispatchJob['jobType']; lockToken: string }): Promise<void> => {
            await lock.releaseIfOwned({ trainerId: job.trainerId, jobType: job.jobType }, job.lockToken);
        },
    });
}

/** Deletes every dispatcher, call-gate and cancel key (`ai:*`). Call it before each test that uses the dispatcher. */
export async function clearDispatcherState(redis: Redis): Promise<void> {
    let cursor = '0';
    do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'ai:*', 'COUNT', 500);
        if (keys.length > 0) {
            await redis.del(...keys);
        }
        cursor = nextCursor;
    } while (cursor !== '0');
}
