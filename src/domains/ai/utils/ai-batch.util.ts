import type { AiCallOptions } from '../providers/ai-provider.interface';
import { LoggerService, RedisKeyManager, RedisPrefix, RedisService } from '@/shared';
import { createHash } from 'crypto';
import { AiJobCancelledError, withAiCallTimeout } from './ai-job.util';
import { isAiRateLimitError } from './ai-rate-limit.util';

/** How many batch calls run at the same time for one job. Keeps the account under the provider rate limit. */
const AI_BATCH_CONCURRENCY = 3;
const AI_BATCH_CACHE_TTL_SECONDS = 60 * 60;
const AI_BATCH_RATE_LIMIT_ATTEMPTS = 3;
const AI_BATCH_RATE_LIMIT_DELAY_MS = 10_000;
const AI_BATCH_CACHE_SCAN_COUNT = 200;

export interface AiBatchProgress {
    /** Batches finished so far (cached ones count too). */
    done: number;
    total: number;
}

export interface AiBatchRunOptions {
    /**
     * Stable cache key for finished batches. Generation passes the trainer id, so a later run for that trainer reuses them.
     * Evaluation passes `<trainerId>:<jobId>`, so only a retry of that job reuses them. Without it, nothing is cached.
     */
    jobKey?: string;
    /** Called after each batch finishes, so the caller can renew its job lock and report progress. */
    onBatchDone?: (progress: AiBatchProgress) => Promise<void>;
    /** Aborted when the job is cancelled: the call in flight is aborted and no new batch starts. */
    signal?: AbortSignal;
    /** Checked before each batch. True stops the run with AiJobCancelledError. */
    isCancelled?: () => Promise<boolean>;
}

export interface RunAiBatchesParams<T> {
    /** Name used in logs and in the cache key, for example 'multiple-choice'. */
    scope: string;
    batchCount: number;
    options: AiBatchRunOptions;
    logger: Pick<LoggerService, 'warn'>;
    redis: RedisService;
    /** One AI call for one batch. The call gets the timeout and abort signal from withAiCallTimeout. */
    invoke: (batchNumber: number, call: AiCallOptions) => Promise<T>;
}

/**
 * Runs AI batches with a small worker pool. Each batch has its own timeout, so the job as a whole has no time limit.
 * Results keep batch order. The first failure stops new batches. Finished batches are cached, so a retry skips them.
 */
export async function runAiBatches<T>(params: RunAiBatchesParams<T>): Promise<T[]> {
    const { scope, batchCount, options, logger, redis, invoke } = params;
    const results: T[] = new Array<T>(batchCount);
    let nextBatch = 0;
    let doneCount = 0;
    let hasFailed = false;
    let firstError: unknown;

    const runOne = async (batchNumber: number): Promise<T> => {
        if (options.isCancelled && (await options.isCancelled())) {
            throw new AiJobCancelledError(options.jobKey ?? scope);
        }

        const cacheKey = options.jobKey ? `${options.jobKey}:${scope}:batch:${batchNumber}` : undefined;
        const cached = cacheKey ? await readCachedBatch<T>(redis, logger, cacheKey) : undefined;
        if (cached !== undefined) {
            doneCount += 1;
            await options.onBatchDone?.({ done: doneCount, total: batchCount });
            return cached;
        }

        // The timeout covers one AI call. Rate-limit waits happen outside it, so they do not count toward it.
        const value = await runWithRateLimitRetry(logger, scope, async () =>
            withAiCallTimeout(async (call) => invoke(batchNumber, call), `${scope} batch`, undefined, options.signal),
        );

        if (cacheKey) {
            await redis.set(RedisPrefix.VOCAB_TRAINER, cacheKey, JSON.stringify(value), AI_BATCH_CACHE_TTL_SECONDS);
        }
        doneCount += 1;
        await options.onBatchDone?.({ done: doneCount, total: batchCount });
        return value;
    };

    const worker = async (): Promise<void> => {
        while (!hasFailed && nextBatch < batchCount) {
            const batchNumber = nextBatch;
            nextBatch += 1;
            try {
                results[batchNumber] = await runOne(batchNumber);
            } catch (error: unknown) {
                if (!hasFailed) {
                    hasFailed = true;
                    firstError = error;
                }
            }
        }
    };

    const workerCount = Math.min(AI_BATCH_CONCURRENCY, batchCount);
    await Promise.all(Array.from({ length: workerCount }, async () => worker()));

    if (hasFailed) {
        throw firstError;
    }
    return results;
}

/**
 * A short fingerprint of the words a generation runs on. Generation puts it in the batch cache key, so a run after a word
 * change never reuses batches made from the old words. The order of the words does not change it.
 */
export function wordSetFingerprint(vocabList: Array<{ id: string; textSource: string; textTargets?: Array<{ textTarget: string }> }>): string {
    const words = vocabList
        .map((vocab) => ({
            id: vocab.id,
            textSource: vocab.textSource,
            textTargets: (vocab.textTargets ?? []).map((target) => target.textTarget).sort(),
        }))
        .sort((left, right) => left.id.localeCompare(right.id));

    return createHash('sha256').update(JSON.stringify(words)).digest('hex').slice(0, 16);
}

/**
 * Deletes every cached batch whose key starts with `jobKey` (for example `<trainerId>:<jobId>` for an evaluation job).
 * Returns how many keys were deleted. Uses SCAN, so it never blocks Redis.
 */
export async function deleteBatchCache(redis: RedisService, jobKey: string): Promise<number> {
    const pattern = RedisKeyManager.generateKey(RedisPrefix.VOCAB_TRAINER, `${jobKey}:*`);
    let cursor = '0';
    let deleted = 0;

    do {
        const [nextCursor, keys] = await redis.client.scan(cursor, 'MATCH', pattern, 'COUNT', AI_BATCH_CACHE_SCAN_COUNT);
        cursor = nextCursor;
        if (keys.length > 0) {
            deleted += await redis.client.del(...keys);
        }
    } while (cursor !== '0');

    return deleted;
}

/**
 * Clears the cached batches of a generation that just succeeded. The cache is keyed by trainer, so without this a later
 * run for the same trainer would reuse the old questions. Does nothing when there is no trainer key.
 */
export async function clearGenerationBatchCache(redis: RedisService, trainerKey: string | undefined, scope: string): Promise<void> {
    if (!trainerKey) {
        return;
    }

    await deleteBatchCache(redis, `${trainerKey}:${scope}`);
}

async function readCachedBatch<T>(redis: RedisService, logger: Pick<LoggerService, 'warn'>, cacheKey: string): Promise<T | undefined> {
    const raw = await redis.get(RedisPrefix.VOCAB_TRAINER, cacheKey);
    if (!raw) {
        return undefined;
    }

    try {
        return JSON.parse(raw) as T;
    } catch {
        logger.warn(`Ignoring unreadable cached AI batch ${cacheKey}`);
        return undefined;
    }
}

/** Retries only when the provider says rate limited (429), waiting a little longer each time. */
async function runWithRateLimitRetry<T>(logger: Pick<LoggerService, 'warn'>, scope: string, run: () => Promise<T>): Promise<T> {
    let attempt = 1;
    for (;;) {
        try {
            return await run();
        } catch (error: unknown) {
            const canRetry = isAiRateLimitError(error) && attempt < AI_BATCH_RATE_LIMIT_ATTEMPTS;
            if (!canRetry) {
                throw error;
            }

            logger.warn(`${scope} batch hit a rate limit (attempt ${attempt}), retrying`);
            await new Promise((resolve) => setTimeout(resolve, AI_BATCH_RATE_LIMIT_DELAY_MS * attempt));
            attempt += 1;
        }
    }
}
