import { EMBEDDING_SPEC } from '@/domains/ai/constants';
import { toVocabPointId } from '@/domains/vocab/utils/vocab-point-id.util';
import { ConfigService } from '@nestjs/config';
import { QdrantService } from './qdrant.service';

const mockClient = {
    getCollections: jest.fn(),
    getCollection: jest.fn(),
    createCollection: jest.fn(),
    createPayloadIndex: jest.fn(),
    upsert: jest.fn(),
    query: jest.fn(),
    queryGroups: jest.fn(),
    delete: jest.fn(),
    scroll: jest.fn(),
    count: jest.fn(),
};

jest.mock('@qdrant/js-client-rest', () => ({
    QdrantClient: jest.fn(() => mockClient),
}));

function existingCollection(size: number = EMBEDDING_SPEC.dimensions): void {
    mockClient.getCollections.mockResolvedValue({ collections: [{ name: EMBEDDING_SPEC.collection }] });
    mockClient.getCollection.mockResolvedValue({ config: { params: { vectors: { size } } } });
}

describe('QdrantService', () => {
    let service: QdrantService;

    beforeEach(() => {
        jest.clearAllMocks();
        mockClient.createPayloadIndex.mockResolvedValue(undefined);
        mockClient.upsert.mockResolvedValue(undefined);
        mockClient.delete.mockResolvedValue(undefined);
        existingCollection();

        const config = {
            getOrThrow: jest.fn((key: string) => (key === 'qdrant.url' ? 'https://qdrant.test' : 'api-key')),
        } as unknown as ConfigService;
        service = new QdrantService(config);
    });

    it('creates the collection and payload indexes when the collection is missing', async () => {
        // Arrange
        mockClient.getCollections.mockResolvedValue({ collections: [] });
        mockClient.createCollection.mockResolvedValue(undefined);
        const vector = [0.1, 0.2];

        // Act
        await service.upsert(toVocabPointId('v1'), vector, { vocabId: 'v1', userId: 'user-1', languageFolderId: 'folder-1' });

        // Assert
        expect(mockClient.createCollection).toHaveBeenCalledWith(EMBEDDING_SPEC.collection, {
            vectors: { size: EMBEDDING_SPEC.dimensions, distance: 'Cosine' },
        });
        expect(mockClient.createPayloadIndex).toHaveBeenCalledWith(EMBEDDING_SPEC.collection, expect.objectContaining({ field_name: 'userId' }));
        expect(mockClient.createPayloadIndex).toHaveBeenCalledWith(EMBEDDING_SPEC.collection, expect.objectContaining({ field_name: 'languageFolderId' }));
    });

    it('refuses to write when the existing collection has a different vector size', async () => {
        // Arrange
        existingCollection(EMBEDDING_SPEC.dimensions + 1);

        // Act / Assert
        await expect(service.upsert(toVocabPointId('v1'), [0.1], { vocabId: 'v1', userId: 'user-1', languageFolderId: 'folder-1' })).rejects.toThrow(/vector size/);
        expect(mockClient.upsert).not.toHaveBeenCalled();
    });

    it('checks the collection only once across repeated calls', async () => {
        // Act
        await service.upsert(toVocabPointId('v1'), [0.1], { vocabId: 'v1', userId: 'user-1', languageFolderId: 'folder-1' });
        await service.upsert(toVocabPointId('v2'), [0.1], { vocabId: 'v2', userId: 'user-1', languageFolderId: 'folder-1' });

        // Assert
        expect(mockClient.getCollections).toHaveBeenCalledTimes(1);
        expect(mockClient.upsert).toHaveBeenCalledTimes(2);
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
        const hits = await service.search([0.1], 'user-1', 10, 'folder-1');

        // Assert
        expect(mockClient.query).toHaveBeenCalledWith(
            EMBEDDING_SPEC.collection,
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

    it('applies only the userId filter when no folder is given', async () => {
        // Arrange
        mockClient.query.mockResolvedValue({ points: [] });

        // Act
        await service.search([0.1], 'user-1', 10);

        // Assert
        expect(mockClient.query).toHaveBeenCalledWith(EMBEDDING_SPEC.collection, expect.objectContaining({ filter: { must: [{ key: 'userId', match: { value: 'user-1' } }] } }));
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
        const groups = await service.searchGrouped([0.1], 'user-1', 5, 3);

        // Assert
        expect(groups).toEqual([{ languageFolderId: 'folder-1', hits: [{ vocabId: 'v1', score: 0.8 }] }]);
    });

    it('does nothing when deleteByIds receives an empty list', async () => {
        // Act
        await service.deleteByIds([]);

        // Assert
        expect(mockClient.getCollections).not.toHaveBeenCalled();
        expect(mockClient.delete).not.toHaveBeenCalled();
    });

    it('follows scroll pagination until there is no next page offset', async () => {
        // Arrange
        mockClient.scroll
            .mockResolvedValueOnce({ points: [{ payload: { vocabId: 'v1' } }], next_page_offset: 'page-2' })
            .mockResolvedValueOnce({ points: [{ payload: { vocabId: 'v2' } }], next_page_offset: null });

        // Act
        const vocabIds = await service.scrollVocabIds();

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
