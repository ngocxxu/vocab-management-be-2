import axios from 'axios';
import CircuitBreaker from 'opossum';

/**
 * A 4xx answer means our request was refused, not that the service is down.
 * Such errors must not count toward opening the circuit.
 */
export function isClientError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
        return false;
    }
    const candidate = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
    const status = candidate.response?.status ?? candidate.status ?? candidate.statusCode;
    return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}

/**
 * A request the user cancelled says nothing about the provider's health, so it does not count either.
 * Without this, a few cancels in a row would open the breaker for every user of that provider.
 */
function isIgnorableError(error: unknown): boolean {
    return isClientError(error) || axios.isCancel(error);
}

/** Options for a breaker that guards a third-party call. `timeoutMs` bounds a hung call. */
export function externalBreakerOptions(timeoutMs: number): CircuitBreaker.Options {
    return {
        timeout: timeoutMs,
        errorThresholdPercentage: 50,
        resetTimeout: 30_000,
        volumeThreshold: 5,
        errorFilter: isIgnorableError,
    };
}

/**
 * Signal for one HTTP call. It aborts after `timeoutMs`, the same limit the breaker uses,
 * so a timed-out request stops instead of running on in the background.
 * `parent` lets the caller's own cancel still work.
 */
export function requestSignal(timeoutMs: number, parent?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(timeoutMs);
    return parent ? AbortSignal.any([parent, timeout]) : timeout;
}
