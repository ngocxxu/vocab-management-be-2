import type { QdrantService } from './qdrant.service';
import { EMBEDDING_MODELS, embeddingSpecId, type EmbeddingModelSpec } from '@/domains/ai/constants';
import type { EmbeddingProvider } from '@/domains/ai/providers/embedding.provider';
import type { EmbeddingModelStateService } from '@/domains/ai/services/embedding-model-state.service';
import { RedisPrefix } from '@/shared/utils/redis-key.util';
import { VocabService } from './vocab.service';

const SERVING: EmbeddingModelSpec = EMBEDDING_MODELS[0];
const OTHER: EmbeddingModelSpec = {
    key: 'other-model-1024',
    provider: 'gemini',
    model: 'other-model',
    dimensions: 1024,
    collection: 'vocab_embeddings_other',
    scoreThreshold: 0.6,
};
const QUERY = 'con mèo';
const VECTOR = [0.1, 0.2, 0.3];
const unused = undefined as never;

describe('VocabService semantic search reads the serving embedding model', () => {
    let embeddingProvider: { embed: jest.Mock };
    let qdrant: { search: jest.Mock; searchGrouped: jest.Mock };
    let redis: { get: jest.Mock; set: jest.Mock };
    let embeddingModels: { getState: jest.Mock };
    let service: VocabService;

    beforeEach(() => {
        embeddingProvider = { embed: jest.fn().mockResolvedValue(VECTOR) };
        qdrant = { search: jest.fn().mockResolvedValue([]), searchGrouped: jest.fn().mockResolvedValue([]) };
        redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };
        embeddingModels = { getState: jest.fn().mockResolvedValue({ serving: OTHER, target: SERVING, stored: null }) };

        service = new VocabService(
            unused,
            unused,
            unused,
            unused,
            unused,
            unused,
            embeddingProvider as unknown as EmbeddingProvider,
            qdrant as unknown as QdrantService,
            redis as never,
            unused,
            embeddingModels as unknown as EmbeddingModelStateService,
        );
    });

    it('embeds the search query with the serving model and searches that model collection', async () => {
        // Act
        await service.searchSemantic(QUERY, 'user-1', 10, 'folder-1');

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledWith(QUERY, 'RETRIEVAL_QUERY', OTHER);
        expect(qdrant.search).toHaveBeenCalledWith(OTHER, VECTOR, 'user-1', 20, 'folder-1');
    });

    it('keys the cached query vector by the serving model', async () => {
        // Act
        await service.searchSemantic(QUERY, 'user-1', 10);

        // Assert
        const [, cacheKey] = redis.get.mock.calls[0] as [RedisPrefix, string];
        expect(cacheKey.startsWith(`embed:${embeddingSpecId(OTHER)}:`)).toBe(true);
    });

    it('does not reuse a vector cached for the previous serving model', async () => {
        // Arrange
        const previousVector = Buffer.from(new Float32Array([9, 9, 9]).buffer).toString('base64');
        redis.get.mockImplementation(async (_prefix: RedisPrefix, key: string) => {
            await Promise.resolve();
            return key.startsWith(`embed:${embeddingSpecId(SERVING)}:`) ? previousVector : null;
        });

        // Act
        await service.searchSemantic(QUERY, 'user-1', 10);

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledWith(QUERY, 'RETRIEVAL_QUERY', OTHER);
        expect(qdrant.search).toHaveBeenCalledWith(OTHER, VECTOR, 'user-1', 20, undefined);
    });

    it('searches the serving model collection for grouped semantic search too', async () => {
        // Act
        await service.searchSemanticGrouped(QUERY, 'user-1', 3, 5);

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledWith(QUERY, 'RETRIEVAL_QUERY', OTHER);
        expect(qdrant.searchGrouped).toHaveBeenCalledWith(OTHER, VECTOR, 'user-1', 3, 5);
    });
});
