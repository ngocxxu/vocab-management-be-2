import { RedisKeyManager, RedisPrefix } from '@/shared';
import { VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS } from './vocab-trainer-job.constants';

/**
 * Bull concurrency on every AI queue. It is the largest allowed `ai.jobs.maxRunning`, so Bull never holds a job the
 * dispatcher has already admitted. The dispatcher is the only admission control.
 */
export const AI_BULL_CONCURRENCY = 20;

/** The recovery tick: releases stale running entries, renews queued locks and dispatches again. */
export const AI_DISPATCH_TICK_MS = 30_000;

export const AI_CANCEL_FLAG_TTL_SECONDS = 6 * 60 * 60;

/** How long a failed generation keeps its trainer row on Retry. A new submit clears it sooner. */
export const AI_GENERATION_FAILED_TTL_SECONDS = 24 * 60 * 60;

/** Limits in the admin AI settings. Each key is a system config (ConfigPipe validates it). */
export const AI_DISPATCH_LIMIT_KEYS = {
    maxRunning: 'ai.jobs.maxRunning',
    maxConcurrent: 'ai.calls.maxConcurrent',
    maxPerMinute: 'ai.calls.maxPerMinute',
} as const;

export const AI_DISPATCH_DEFAULTS = { maxRunning: 4, maxConcurrent: 6, maxPerMinute: 20 } as const;

/** Inclusive min and max of each limit. A stored value outside the range is ignored and the default is used. */
export const AI_DISPATCH_LIMIT_RANGES = {
    maxRunning: { min: 1, max: 20 },
    maxConcurrent: { min: 1, max: 50 },
    maxPerMinute: { min: 1, max: 600 },
} as const;

/** Number of recent OK provider calls used to estimate the wait time of a queued job. */
export const AI_ESTIMATE_SAMPLE_CALLS = 20;

/** Per-call latency used for the wait estimate when there is no call history yet. */
export const AI_ESTIMATE_FALLBACK_CALL_MS = 30 * 1000;

/** How often a waiting provider call polls for a free permit or RPM slot. */
export const AI_CALL_WAIT_POLL_MS = 100;

/** A permit waiter not seen for this long is dropped, so a dead process cannot block the queue forever. */
export const AI_CALL_WAITER_STALE_MS = 10 * 60 * 1000;

/** Time a permit stays held beyond the call timeout, so the holder's own timeout fires before the permit expires. */
export const AI_CALL_PERMIT_MARGIN_MS = 30 * 1000;

export const AI_CALL_DEFAULT_TIMEOUT_MS = 120 * 1000;

export const AI_RPM_WINDOW_MS = 60 * 1000;

/** Lock TTL used while a job waits in the queue (the tick renews it). Same value as a running job. */
export const AI_QUEUED_LOCK_TTL_SECONDS = VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS;

/** Redis keys of the dispatcher and the call gate. Lua scripts build the per-user keys from the prefixes below. */
export const AI_DISPATCH_KEYS = {
    ready: RedisKeyManager.generateKey(RedisPrefix.AI, 'dispatch', 'ready'),
    running: RedisKeyManager.generateKey(RedisPrefix.AI, 'dispatch', 'running'),
    /** Prefix + userId. Holds the pending entries of that user, in order. */
    pendingPrefix: RedisKeyManager.generateKey(RedisPrefix.AI, 'dispatch', 'pending', ''),
    /** Prefix + userId. Holds the running entry (jobId, trainer, type, lock token) of that user. */
    runningJobPrefix: RedisKeyManager.generateKey(RedisPrefix.AI, 'dispatch', 'running-job', ''),
    holders: RedisKeyManager.generateKey(RedisPrefix.AI, 'calls', 'holders'),
    waiting: RedisKeyManager.generateKey(RedisPrefix.AI, 'calls', 'waiting'),
    rpm: RedisKeyManager.generateKey(RedisPrefix.AI, 'calls', 'rpm'),
    cancel: (jobId: string): string => RedisKeyManager.generateKey(RedisPrefix.AI, 'cancel', jobId),
    /** Set when a generation of this trainer failed for good. Cleared by the next submit. */
    generationFailed: (trainerId: string): string => RedisKeyManager.generateKey(RedisPrefix.AI, 'generation-failed', trainerId),
} as const;
