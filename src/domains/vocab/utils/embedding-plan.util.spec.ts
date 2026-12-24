import { planEmbedding } from './embedding-plan.util';

const SERVING = 'gemini-embedding-001:768:vocab_embeddings';
const TARGET = 'test-embedding-model:1536:vocab_embeddings_test_1536';

const steady = { servingSpecId: SERVING, targetSpecId: SERVING };
const building = { servingSpecId: SERVING, targetSpecId: TARGET };

describe('planEmbedding', () => {
    it('skips a row whose text and spec already match the target', () => {
        const plan = planEmbedding({ textHash: 'h1', contentHash: 'h1', embeddingSpec: TARGET }, building);

        expect(plan).toEqual({ action: 'skip' });
    });

    it('embeds once when serving and target are the same model and the text changed', () => {
        const plan = planEmbedding({ textHash: 'h2', contentHash: 'h1', embeddingSpec: SERVING }, steady);

        expect(plan).toEqual({ action: 'embed', embedServing: false, embedTarget: true });
    });

    it('embeds once when serving and target are the same model and the row has an old spec', () => {
        const plan = planEmbedding({ textHash: 'h1', contentHash: 'h1', embeddingSpec: 'old-spec' }, steady);

        expect(plan).toEqual({ action: 'embed', embedServing: false, embedTarget: true });
    });

    it('embeds only the target during a build when the text did not change', () => {
        const plan = planEmbedding({ textHash: 'h1', contentHash: 'h1', embeddingSpec: SERVING }, building);

        expect(plan).toEqual({ action: 'embed', embedServing: false, embedTarget: true });
    });

    it('embeds both models during a build when the text changed, so search stays current', () => {
        const plan = planEmbedding({ textHash: 'h2', contentHash: 'h1', embeddingSpec: SERVING }, building);

        expect(plan).toEqual({ action: 'embed', embedServing: true, embedTarget: true });
    });

    it('embeds both models for a row that was never embedded', () => {
        const plan = planEmbedding({ textHash: 'h1', contentHash: null, embeddingSpec: null }, building);

        expect(plan).toEqual({ action: 'embed', embedServing: true, embedTarget: true });
    });
});
