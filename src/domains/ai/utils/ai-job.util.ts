import type { AiCallOptions } from '../providers/ai-provider.interface';
import { captureSentryException } from '@/shared';
import type { Job } from 'bull';
import { VOCAB_TRAINER_AI_CONFIG } from '../constants/vocab-trainer-job.constants';
import { isAiRateLimitError } from './ai-rate-limit.util';

export class StaleAiJobError extends Error {
    public constructor(jobId: string, userId: string) {
        super(`Job ${jobId} was superseded or its lock expired for user ${userId}`);
        this.name = 'StaleAiJobError';
    }
}

/** The user cancelled the job. Not retried: the processor stops and writes nothing. */
export class AiJobCancelledError extends Error {
    public constructor(jobId: string) {
        super(`Job ${jobId} was cancelled`);
        this.name = 'AiJobCancelledError';
    }
}

export class AiCallTimeoutError extends Error {
    public constructor(label: string, timeoutMs: number) {
        super(`${label} timed out after ${timeoutMs}ms`);
        this.name = 'AiCallTimeoutError';
    }
}

/** The AI reply has no result for a submitted answer. The attempt fails and Bull retries it. Nothing is graded from a guess. */
export class AiIncompleteResponseError extends Error {
    public constructor(missingCount: number, expectedCount: number) {
        super(`AI reply is incomplete: ${missingCount} of ${expectedCount} answers have no result`);
        this.name = 'AiIncompleteResponseError';
    }
}

/** Returns every result in order. Throws when a submitted answer has none: a missing result is never replaced by a default grade. */
export function requireAllGraded<T>(results: ReadonlyArray<T | undefined>, expectedCount: number): T[] {
    const graded: T[] = [];
    let missingCount = 0;

    for (let index = 0; index < expectedCount; index += 1) {
        const result = results[index];
        if (result === undefined) {
            missingCount += 1;
        } else {
            graded.push(result);
        }
    }

    if (missingCount > 0) {
        throw new AiIncompleteResponseError(missingCount, expectedCount);
    }

    return graded;
}

export type AiCallFailureKind = 'timeout' | 'incomplete' | 'other';

/**
 * The kind shown in the failure log line. It comes from the error class only. Error text can quote the student's answer
 * (a JSON parse error quotes part of the reply), so the text is never logged.
 */
export function aiCallFailureKind(error: unknown): AiCallFailureKind {
    if (error instanceof AiCallTimeoutError) {
        return 'timeout';
    }
    if (error instanceof AiIncompleteResponseError) {
        return 'incomplete';
    }
    return 'other';
}

/** Who made an AI call, for the diagnostics line. It is never sent to the provider. */
export interface AiCallTrace {
    jobId: string;
    attempt: number;
}

/**
 * Runs one AI call under a deadline. At the deadline the call's signal is aborted with the timeout error, so the HTTP request
 * stops instead of running on and being thrown away. The caller gets the timeout error at the same moment.
 */
export async function withAiCallTimeout<T>(
    run: (call: AiCallOptions) => Promise<T>,
    label: string,
    timeoutMs = VOCAB_TRAINER_AI_CONFIG.AI_CALL_TIMEOUT_SECONDS * 1000,
    external?: AbortSignal,
): Promise<T> {
    const controller = new AbortController();
    const timeoutError = new AiCallTimeoutError(label, timeoutMs);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            controller.abort(timeoutError);
            reject(timeoutError);
        }, timeoutMs);
    });

    // A job cancel aborts the call through the external signal: the call stops and the caller gets the cancel reason.
    let onExternalAbort: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
        onExternalAbort = (): void => {
            controller.abort(external?.reason);
            reject(external?.reason);
        };
        if (external?.aborted) {
            onExternalAbort();
        }
        external?.addEventListener('abort', onExternalAbort, { once: true });
    });

    try {
        return await Promise.race([run({ signal: controller.signal, timeoutMs }), timeout, cancelled]);
    } finally {
        clearTimeout(timer);
        if (onExternalAbort) {
            external?.removeEventListener('abort', onExternalAbort);
        }
    }
}

/**
 * Milliseconds left in a job's time budget. The AI steps of one job share that budget, so each step is capped by what is left.
 * Never negative.
 */
export function remainingJobBudgetMs(jobStartedAtMs: number, jobBudgetMs: number, nowMs: number = Date.now()): number {
    return Math.max(0, jobBudgetMs - (nowMs - jobStartedAtMs));
}

export interface AiJobFailure {
    /** Retrying cannot help (rate limit, stale lock): Bull must not retry. */
    permanent: boolean;
    /** No further attempt will run: the FE gets `failed` and the user lock is released. */
    finalAttempt: boolean;
}

export function classifyAiJobFailure(job: Pick<Job, 'attemptsMade' | 'opts'>, error: unknown): AiJobFailure {
    const permanent = error instanceof StaleAiJobError || error instanceof AiJobCancelledError || isAiRateLimitError(error);
    const finalAttempt = permanent || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    return { permanent, finalAttempt };
}

/**
 * Whether a final failure may mark the submit as grading_failed (#17). A stale job lost the user's lock. When another job holds the
 * lock now, that job owns the submit's state, so the stale job must not write it. `activeJob` is read only for a stale job.
 */
export async function mayRecordGradingFailure(error: unknown, activeJob: () => Promise<unknown>): Promise<boolean> {
    if (!(error instanceof StaleAiJobError)) {
        return true;
    }

    return !(await activeJob());
}

/**
 * Marks a grading as failed so the client can regrade it (#17). It never throws: a failed write is logged and reported,
 * so the caller still releases the user's job lock. Returns true only when a row was marked.
 */
export async function recordGradingFailure(markFailed: () => Promise<number>, logger: { error: (message: string) => void }, jobId: string): Promise<boolean> {
    try {
        return (await markFailed()) > 0;
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`Could not mark the grading of job ${jobId} as failed: ${message}`);
        captureSentryException(error);

        return false;
    }
}
