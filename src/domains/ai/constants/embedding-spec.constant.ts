/**
 * The embedding models the admin can switch between. Each entry is one vector space: its model, its output
 * dimensions, its own Qdrant collection, and the semantic search score cutoff measured for it.
 *
 * Thresholds are not reusable across models, so an entry is listed only after its threshold was measured. The 0.62
 * of the default entry was measured against real gemini-embedding-001 output (RETRIEVAL_DOCUMENT "word | translation",
 * RETRIEVAL_QUERY single words): related pairs scored 0.67-0.80, unrelated pairs 0.57-0.61. It is a small-sample
 * heuristic, so recheck it if real usage shows false negatives or false positives.
 *
 * The default entry keeps its exact values. Its spec id is stored on every vocab row, so changing it re-embeds
 * everything on deploy. To add a model: add an entry with a NEW collection name and a measured threshold, then
 * follow docs/features/semantic-search.md. Never reuse a collection name for a different model.
 */
export interface EmbeddingModelSpec {
    readonly key: string;
    readonly provider: 'gemini';
    readonly model: string;
    readonly dimensions: number;
    readonly collection: string;
    readonly scoreThreshold: number;
}

export const EMBEDDING_MODELS: readonly EmbeddingModelSpec[] = [
    {
        key: 'gemini-embedding-001-768',
        provider: 'gemini',
        model: 'gemini-embedding-001',
        dimensions: 768,
        collection: 'vocab_embeddings',
        scoreThreshold: 0.62,
    },
];

export const DEFAULT_EMBEDDING_KEY = 'gemini-embedding-001-768';

/**
 * Stored per row in `vocab_embedding_state.embedding_spec`, so a row knows which vector space it was embedded into.
 * It includes the collection: a renamed collection is a new space with no vectors.
 */
export function embeddingSpecId(spec: EmbeddingModelSpec): string {
    return `${spec.model}:${spec.dimensions}:${spec.collection}`;
}
