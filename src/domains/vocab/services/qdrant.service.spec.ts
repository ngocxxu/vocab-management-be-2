import { EMBEDDING_MODELS, type EmbeddingModelSpec } from '@/domains/ai/constants';
import { toVocabPointId } from '@/domains/vocab/utils/vocab-point-id.util';
import type { LoggerService } from '@/shared/services/logger.service';
import { ConfigService } from '@nestjs/config';
import { QdrantService } from './qdrant.service';

const mockClient = {
    getCollections: jest.fn(),
    getCollection: jest.fn(),
    createCollection: jest.fn(),
    createPayloadIndex: jest.fn(),
    upsert: jest.fn(),
    setPayload: jest.fn(),
    query: jest.fn(),
    queryGroups: jest.fn(),
    delete: jest.fn(),
    scroll: jest.fn(),
    count: jest.fn(),
};

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as LoggerService;

jest.mock('@qdrant/js-client-rest', () => ({
    QdrantClient: jest.fn(() => mockClient),
}));

const SERVING = EMBEDDING_MODELS[0];
const OTHER: EmbeddingModelSpec = {
    key: 'other-model-1536',
    provider: 'gemini',
    model: 'other-embedding-model',
    dimensions: 1536,
    collection: 'vocab_embeddings_other',
    scoreThreshold: 0.7,
};
const POINT = toVocabPointId('v1');
const PAYLOAD = { vocabId: 'v1', userId: 'user-1', languageFolderId: 'folder-1' };

function existingCollection(spec: EmbeddingModelSpec, size: number = spec.dimensions): void {
    mockClient.getCollections.mockResolvedValue({ collections: [{ name: spec.collection }] });
    mockClient.getCollection.mockResolvedValue({ config: { params: { vectors: { size } } } });
}

describe('QdrantService', () => {
    let service: QdrantService;

    beforeEach(() => {
        jest.clearAllMocks();
        mockClient.createPayloadIndex.mockResolvedValue(undefined);
        mockClient.upsert.mockResolvedValue(undefined);
        mockClient.setPayload.mockResolvedValue(undefined);
        mockClient.delete.mockResolvedValue(undefined);
        existingCollection(SERVING);

        const config = {
            getOrThrow: jest.fn((key: string) => (key === 'qdrant.url' ? 'https://qdrant.test' : 'api-key')),
        } as unknown as ConfigService;
        service = new QdrantService(config, logger);
    });

    it('creates the collection and payload indexes when the collection is missing', async () => {
        // Arrange
        mockClient.getCollections.mockResolvedValue({ collections: [] });
        mockClient.createCollection.mockResolvedValue(undefined);

        // Act
        await service.upsert(SERVING, POINT, [0.1, 0.2], PAYLOAD);

        // Assert
        expect(mockClient.createCollection).toHaveBeenCalledWith(SERVING.collection, {
            vectors: { size: SERVING.dimensions, distance: 'Cosine' },
        });
        expect(mockClient.createPayloadIndex).toHaveBeenCalledWith(SERVING.collection, expect.objectContaining({ field_name: 'userId' }));
        expect(mockClient.createPayloadIndex).toHaveBeenCalledWith(SERVING.collection, expect.objectContaining({ field_name: 'languageFolderId' }));
    });

    it('refuses to write when the existing collection has a different vector size', async () => {
        // Arrange
        existingCollection(SERVING, SERVING.dimensions + 1);

        // Act / Assert
        await expect(service.upsert(SERVING, POINT, [0.1], PAYLOAD)).rejects.toThrow(/vector size/);
        expect(mockClient.upsert).not.toHaveBeenCalled();
    });

    it('checks the collection only once across repeated calls', async () => {
        // Act
        await service.upsert(SERVING, POINT, [0.1], PAYLOAD);
        await service.upsert(SERVING, toVocabPointId('v2'), [0.1], { ...PAYLOAD, vocabId: 'v2' });

        // Assert
        expect(mockClient.getCollections).toHaveBeenCalledTimes(1);
        expect(mockClient.upsert).toHaveBeenCalledTimes(2);
    });

    it('checks a second model collection on its own, and creates it when it is missing', async () => {
        // Act
        await service.upsert(SERVING, POINT, [0.1], PAYLOAD);
        await service.upsert(OTHER, POINT, [0.1], PAYLOAD);

        // Assert
        expect(mockClient.getCollections).toHaveBeenCalledTimes(2);
        expect(mockClient.createCollection).toHaveBeenCalledWith(OTHER.collection, {
            vectors: { size: OTHER.dimensions, distance: 'Cosine' },
        });
    });

    it('sets payload fields on one point without touching its vector', async () => {
        // Act
        await service.setPayload(OTHER, POINT, { languageFolderId: 'folder-2' });

        // Assert
        expect(mockClient.setPayload).toHaveBeenCalledWith(OTHER.collection, {
            wait: true,
            points: [POINT],
            payload: { languageFolderId: 'folder-2' },
        });
        expect(mockClient.upsert).not.toHaveBeenCalled();
    });

    it('filters search by userId and languageFolderId, then keeps only hits with a vocabId', async () => {
        // Arrange
        mockClient.query.mockResolvedValue({
            points: [
                { score: 0.9, payload: { vocabId: 'v1' } },
                { score: 0.5, payload: {} },
            ],
        });

        // Act
        const hits = await service.search(SERVING, [0.1], 'user-1', 10, 'folder-1');

        // Assert
        expect(mockClient.query).toHaveBeenCalledWith(
            SERVING.collection,
            expect.objectContaining({
                filter: {
                    must: [
                        { key: 'userId', match: { value: 'user-1' } },
                        { key: 'languageFolderId', match: { value: 'folder-1' } },
                    ],
                },
            }),
        );
        expect(hits).toEqual([{ vocabId: 'v1', score: 0.9 }]);
    });

    it('searches the collection of the given model with that model threshold', async () => {
        // Arrange
        mockClient.query.mockResolvedValue({ points: [] });

        // Act
        await service.search(OTHER, [0.1], 'user-1', 10);

        // Assert
        expect(mockClient.query).toHaveBeenCalledWith(OTHER.collection, expect.objectContaining({ score_threshold: OTHER.scoreThreshold }));
    });

    it('applies only the userId filter when no folder is given', async () => {
        // Arrange
        mockClient.query.mockResolvedValue({ points: [] });

        // Act
        await service.search(SERVING, [0.1], 'user-1', 10);

        // Assert
        expect(mockClient.query).toHaveBeenCalledWith(SERVING.collection, expect.objectContaining({ filter: { must: [{ key: 'userId', match: { value: 'user-1' } }] } }));
    });

    it('drops groups with no usable hits in searchGrouped', async () => {
        // Arrange
        mockClient.queryGroups.mockResolvedValue({
            groups: [
                { id: 'folder-1', hits: [{ score: 0.8, payload: { vocabId: 'v1' } }] },
                { id: 'folder-2', hits: [{ score: 0.7, payload: {} }] },
            ],
        });

        // Act
        const groups = await service.searchGrouped(SERVING, [0.1], 'user-1', 5, 3);

        // Assert
        expect(groups).toEqual([{ languageFolderId: 'folder-1', hits: [{ vocabId: 'v1', score: 0.8 }] }]);
    });

    it('does nothing when deleteByIds receives an empty list', async () => {
        // Act
        await service.deleteByIds(SERVING, []);

        // Assert
        expect(mockClient.getCollections).not.toHaveBeenCalled();
        expect(mockClient.delete).not.toHaveBeenCalled();
    });

    it('deletes points from the collection of the given model only', async () => {
        // Act
        await service.deleteByIds(OTHER, [POINT]);

        // Assert
        expect(mockClient.delete).toHaveBeenCalledWith(OTHER.collection, { wait: true, points: [POINT] });
    });

    it('follows scroll pagination until there is no next page offset', async () => {
        // Arrange
        mockClient.scroll
            .mockResolvedValueOnce({ points: [{ payload: { vocabId: 'v1' } }], next_page_offset: 'page-2' })
            .mockResolvedValueOnce({ points: [{ payload: { vocabId: 'v2' } }], next_page_offset: null });

        // Act
        const vocabIds = await service.scrollVocabIds(SERVING);

        // Assert
        expect(vocabIds).toEqual(['v1', 'v2']);
        expect(mockClient.scroll).toHaveBeenCalledTimes(2);
    });

    it('swallows keep-alive failures so the scheduler never crashes', async () => {
        // Arrange
        mockClient.getCollections.mockRejectedValue(new Error('cluster suspended'));

        // Act / Assert
        await expect(service.keepAlive()).resolves.toBeUndefined();
    });
});
