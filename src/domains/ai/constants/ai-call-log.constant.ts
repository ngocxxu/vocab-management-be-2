/** ai_call_log keeps rows for RETENTION_DAYS. The admin summary accepts a window of at most MAX_SUMMARY_DAYS. */
export const AI_CALL_LOG = {
    RETENTION_DAYS: 30,
    MAX_SUMMARY_DAYS: 30,
    DEFAULT_SUMMARY_DAYS: 7,
    /** Each night the rollup refills the last this many complete days. A missed night is repaired within this window. */
    ROLLUP_LOOKBACK_DAYS: 7,
} as const;

/**
 * Task names of the embedding calls in ai_call_log. They are not AI_TASK values, so ai.task.* cannot change them: the model
 * is chosen in the embedding model registry; each model has its own vectors.
 */
export const EMBEDDING_CALL_TASK = {
    /** The vocab embedding worker embeds vocab text in the background. */
    VOCAB_EMBEDDING: 'vocab-embedding',
    /** Semantic search embeds the user's query while the user waits. */
    VOCAB_SEARCH_EMBEDDING: 'vocab-search-embedding',
} as const;

export type EmbeddingCallTask = (typeof EMBEDDING_CALL_TASK)[keyof typeof EMBEDDING_CALL_TASK];

export const EMBEDDING_CALL_TASK_VALUES: readonly EmbeddingCallTask[] = Object.values(EMBEDDING_CALL_TASK);
