/**
 * Time limits for one HTTP call to an AI provider, in milliseconds.
 * A caller can set a shorter limit for one call with AiCallOptions.timeoutMs. Callers pass at most MAX_REQUEST_TIMEOUT_MS.
 */
export const AI_CALL_LIMITS = {
    /** Used when the caller sets no timeoutMs. Chat and generation replies can be slow, so the limit is generous. */
    DEFAULT_REQUEST_TIMEOUT_MS: 90_000,
    /** The largest timeoutMs any caller passes (translation evaluation). */
    MAX_REQUEST_TIMEOUT_MS: 120_000,
    /**
     * Circuit breaker cap. It must stay above MAX_REQUEST_TIMEOUT_MS. The breaker does not abort the HTTP request,
     * so a breaker that fires first would leave the request running in the background.
     */
    BREAKER_TIMEOUT_MS: 130_000,
} as const;
