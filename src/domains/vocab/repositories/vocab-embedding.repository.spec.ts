import { EMBEDDING_MODELS, embeddingSpecId } from '@/domains/ai/constants';
import { VocabEmbeddingRepository } from './vocab-embedding.repository';

const SPEC_ID = embeddingSpecId(EMBEDDING_MODELS[0]);

/** `$queryRaw` is a tagged template: the mock receives the literal SQL parts first, then the interpolated values. */
function sqlParts(mock: jest.Mock, callIndex = 0): string {
    const [parts] = mock.mock.calls[callIndex] as [readonly string[]];
    return Array.from(parts).join('?');
}

describe('VocabEmbeddingRepository.claimDue', () => {
    test('ranks rows whose source changed ahead of the rest, so an edit reaches search before a backlog rebuild', async () => {
        // Arrange
        const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
        const repository = new VocabEmbeddingRepository(prisma as never);

        // Act
        await repository.claimDue(20, 'pod-1', SPEC_ID);

        // Assert
        expect(sqlParts(prisma.$queryRaw)).toContain('ORDER BY (s.source_version IS DISTINCT FROM');
    });
});

describe('VocabEmbeddingRepository.countBuildProgress', () => {
    test('returns the total, pending and failing counts from the database row', async () => {
        // Arrange
        const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ total: 10, pending: 4, failing: 1 }]) };
        const repository = new VocabEmbeddingRepository(prisma as never);

        // Act
        const progress = await repository.countBuildProgress(SPEC_ID);

        // Assert
        expect(progress).toEqual({ total: 10, pending: 4, failing: 1 });
    });

    test('LEFT JOINs the state table, so a vocab with no state row counts as pending', async () => {
        // Arrange
        const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ total: 0, pending: 0, failing: 0 }]) };
        const repository = new VocabEmbeddingRepository(prisma as never);

        // Act
        await repository.countBuildProgress(SPEC_ID);

        // Assert
        expect(sqlParts(prisma.$queryRaw)).toContain('LEFT JOIN vocab_embedding_state s ON s.vocab_id = cv.id');
        const queryArgs = prisma.$queryRaw.mock.calls[0] as unknown[];
        expect(JSON.stringify(queryArgs.slice(1))).toContain(SPEC_ID);
    });
});

describe('VocabEmbeddingRepository.markEmptied', () => {
    test('clears the content hash and stamps the spec, so a later non-empty text reads as changed', async () => {
        // Arrange
        const prisma = { vocabEmbeddingState: { update: jest.fn().mockResolvedValue({}) } };
        const repository = new VocabEmbeddingRepository(prisma as never);

        // Act
        await repository.markEmptied('v1', '7', SPEC_ID);

        // Assert
        expect(prisma.vocabEmbeddingState.update).toHaveBeenCalledWith({
            where: { vocabId: 'v1' },
            data: expect.objectContaining({ sourceVersion: '7', contentHash: null, embeddingSpec: SPEC_ID, attempt: 0 }),
        });
    });
});
