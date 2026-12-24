import { DEFAULT_EMBEDDING_KEY, EMBEDDING_MODELS, embeddingSpecId } from './embedding-spec.constant';

function defaultModel() {
    const spec = EMBEDDING_MODELS.find((model) => model.key === DEFAULT_EMBEDDING_KEY);
    if (!spec) {
        throw new Error(`Default embedding model "${DEFAULT_EMBEDDING_KEY}" is not in the registry`);
    }
    return spec;
}

describe('embedding model registry', () => {
    // A change to these values makes every vocab embed again. Update these expectations on purpose, never by accident.
    it('keeps the default model id, so a deploy does not re-embed every vocab', () => {
        expect(embeddingSpecId(defaultModel())).toBe('gemini-embedding-001:768:vocab_embeddings');
    });

    it('keeps the default score threshold measured for this model', () => {
        expect(defaultModel().scoreThreshold).toBe(0.62);
    });

    it('gives every model its own key and its own collection', () => {
        const keys = EMBEDDING_MODELS.map((model) => model.key);
        const collections = EMBEDDING_MODELS.map((model) => model.collection);

        expect(new Set(keys).size).toBe(keys.length);
        expect(new Set(collections).size).toBe(collections.length);
    });
});
