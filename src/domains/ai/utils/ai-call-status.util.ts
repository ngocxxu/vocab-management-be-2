import type { AiCallStatus } from '@prisma/client';
import axios from 'axios';
import { AiCallTimeoutError } from './ai-job.util';
import { isAiRateLimitError } from './ai-rate-limit.util';

/** Error names that mean a timeout fired inside an HTTP client or the fetch layer. */
const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set(['TimeoutError', 'AbortError', 'CanceledError']);

/** The Gemini SDK sets no error name. Its abort error has this fixed message prefix, and that is the only marker. */
const GEMINI_ABORT_MESSAGE_PREFIX = '[GoogleGenerativeAI Error]: Request aborted';

/** Set by the opossum circuit breaker when it refuses a call because the circuit is open. */
const BREAKER_OPEN_CODE = 'EOPENBREAKER';

/** The status of a call whose signal was aborted. A timeout reason means the deadline fired. Any other reason is a cancel. */
export function abortedCallStatus(signal: AbortSignal): AiCallStatus {
    return signal.reason instanceof AiCallTimeoutError ? 'TIMEOUT' : 'CANCELLED';
}

/**
 * Maps an error from one AI call to its log status. Only the class, name and code are read. The message can quote
 * the student's answer, so it is never logged (the Gemini prefix is the one message check, and it is fixed SDK text).
 */
export function classifyAiCallError(error: unknown, signal?: AbortSignal): AiCallStatus {
    if (signal?.aborted) {
        return abortedCallStatus(signal);
    }
    if (error instanceof AiCallTimeoutError || isProviderTimeout(error)) {
        return 'TIMEOUT';
    }
    if (isBreakerOpen(error) || isAiRateLimitError(error)) {
        return 'REJECTED';
    }
    return 'ERROR';
}

/** A timeout the provider's own cap raised. The caller set no signal, so nothing else cancels the call. */
function isProviderTimeout(error: unknown): boolean {
    if (axios.isCancel(error)) {
        return true;
    }
    if (!(error instanceof Error)) {
        return false;
    }

    return TIMEOUT_ERROR_NAMES.has(error.name) || error.message.startsWith(GEMINI_ABORT_MESSAGE_PREFIX);
}

function isBreakerOpen(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === BREAKER_OPEN_CODE;
}
