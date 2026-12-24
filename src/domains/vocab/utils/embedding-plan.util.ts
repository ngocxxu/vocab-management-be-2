/** The facts about one row that decide what to embed. */
export type EmbeddingRowFacts = {
    /** Hash of the text the worker would embed now. */
    textHash: string;
    /** Hash of the text the stored vectors were built from. Null when the row was never embedded. */
    contentHash: string | null;
    /** The spec id the row was last embedded into. Null when never embedded. */
    embeddingSpec: string | null;
};

export type EmbeddingSpecPair = {
    servingSpecId: string;
    targetSpecId: string;
};

export type EmbeddingPlan = { action: 'skip' } | { action: 'embed'; embedServing: boolean; embedTarget: boolean };

/**
 * Decides which models to call for one row.
 *
 * - The target needs a call when the text changed, or the row is not on the target yet.
 * - The serving model needs a call only when the text changed. A row not edited since its last serving embed already
 *   has a valid serving vector. While a build runs, an edit must update both, so search never misses a new edit.
 * - When serving and target are the same model, there is one call, never two.
 */
export function planEmbedding(row: EmbeddingRowFacts, specs: EmbeddingSpecPair): EmbeddingPlan {
    const textChanged = row.textHash !== row.contentHash;
    const onTarget = row.embeddingSpec === specs.targetSpecId;

    if (!textChanged && onTarget) {
        return { action: 'skip' };
    }

    if (specs.servingSpecId === specs.targetSpecId) {
        return { action: 'embed', embedServing: false, embedTarget: true };
    }

    return { action: 'embed', embedServing: textChanged, embedTarget: true };
}
