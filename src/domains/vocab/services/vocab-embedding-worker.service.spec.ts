import type { ClaimedVocab, VocabEmbeddingRepository } from '../repositories';
import { EMBEDDING_SPEC_ID } from '@/domains/ai/constants';
import type { EmbeddingProvider } from '@/domains/ai/providers/embedding.provider';
import { toVocabPointId } from '@/domains/vocab/utils/vocab-point-id.util';
import { createHash } from 'node:crypto';
import { QdrantService } from './qdrant.service';
import { VocabEmbeddingWorkerService } from './vocab-embedding-worker.service';

const BASE_BACKOFF_MS = 60_000;

function sha256(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

function claimed(overrides: Partial<ClaimedVocab> = {}): ClaimedVocab {
    return {
        vocabId: 'v1',
        textSource: 'hola',
        userId: 'user-1',
        languageFolderId: 'folder-1',
        sourceVersion: '1',
        contentHash: null,
        embeddingSpec: null,
        textTargets: ['hello'],
        ...overrides,
    };
}

describe('VocabEmbeddingWorkerService', () => {
    let repository: {
        seedMissingState: jest.Mock;
        findOrphans: jest.Mock;
        deleteState: jest.Mock;
        claimDue: jest.Mock;
        markUnchanged: jest.Mock;
        markEmbedded: jest.Mock;
        markFailed: jest.Mock;
        getAttempt: jest.Mock;
        releaseLease: jest.Mock;
    };
    let embeddingProvider: { embed: jest.Mock };
    let qdrant: { upsert: jest.Mock; deleteByIds: jest.Mock };
    let logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
    let worker: VocabEmbeddingWorkerService;

    /** run() is private; the tick and CDC paths both reach it, so tests call it directly. */
    const runOnce = async (): Promise<void> => (worker as unknown as { run: () => Promise<void> }).run();

    beforeEach(() => {
        repository = {
            seedMissingState: jest.fn().mockResolvedValue(0),
            findOrphans: jest.fn().mockResolvedValue([]),
            deleteState: jest.fn().mockResolvedValue(undefined),
            claimDue: jest.fn().mockResolvedValue([]),
            markUnchanged: jest.fn().mockResolvedValue(undefined),
            markEmbedded: jest.fn().mockResolvedValue(undefined),
            markFailed: jest.fn().mockResolvedValue(undefined),
            getAttempt: jest.fn().mockResolvedValue(0),
            releaseLease: jest.fn().mockResolvedValue(undefined),
        };
        embeddingProvider = { embed: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]) };
        qdrant = { upsert: jest.fn().mockResolvedValue(undefined), deleteByIds: jest.fn().mockResolvedValue(undefined) };
        logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

        worker = new VocabEmbeddingWorkerService(
            repository as unknown as VocabEmbeddingRepository,
            embeddingProvider as unknown as EmbeddingProvider,
            qdrant as unknown as QdrantService,
            logger as unknown as ConstructorParameters<typeof VocabEmbeddingWorkerService>[3],
        );
    });

    it('deletes Qdrant points and state rows for orphaned vocab', async () => {
        // Arrange
        repository.findOrphans.mockResolvedValue(['v1']);

        // Act
        await runOnce();

        // Assert
        expect(qdrant.deleteByIds).toHaveBeenCalledWith([toVocabPointId('v1')]);
        expect(repository.deleteState).toHaveBeenCalledWith(['v1']);
    });

    it('marks empty text as unchanged without calling the embedding model', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ textSource: '   ', textTargets: [] })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).not.toHaveBeenCalled();
        expect(repository.markUnchanged).toHaveBeenCalledWith('v1', '1', EMBEDDING_SPEC_ID);
    });

    it('embeds a due vocab, upserts the point, and records the new content hash', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ contentHash: 'stale-hash', embeddingSpec: EMBEDDING_SPEC_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledWith('hola | hello', 'RETRIEVAL_DOCUMENT');
        expect(qdrant.upsert).toHaveBeenCalledWith(toVocabPointId('v1'), [0.1, 0.2, 0.3], {
            vocabId: 'v1',
            userId: 'user-1',
            languageFolderId: 'folder-1',
        });
        expect(repository.markEmbedded).toHaveBeenCalledWith('v1', '1', sha256('hola | hello'), EMBEDDING_SPEC_ID);
    });

    it('skips re-embedding when both the text and the embedding model are unchanged', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ contentHash: sha256('hola | hello'), embeddingSpec: EMBEDDING_SPEC_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).not.toHaveBeenCalled();
        expect(repository.markUnchanged).toHaveBeenCalledWith('v1', '1', EMBEDDING_SPEC_ID);
    });

    it('re-embeds when the text hash matches but the embedding model changed', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ contentHash: sha256('hola | hello'), embeddingSpec: 'old-model:768' })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledTimes(1);
    });

    it('schedules a retry with exponential backoff when embedding fails', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed()]);
        repository.getAttempt.mockResolvedValue(2);
        embeddingProvider.embed.mockRejectedValue(new Error('boom'));

        // Act
        await runOnce();

        // Assert
        expect(repository.markFailed).toHaveBeenCalledWith('v1', 'boom', 2, BASE_BACKOFF_MS * 2 ** 2);
    });

    it('releases the lease for the rate-limited row and every row after it, then stops the batch', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ vocabId: 'v1' }), claimed({ vocabId: 'v2' })]);
        embeddingProvider.embed.mockRejectedValue(new Error('Rate limit exceeded'));

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledTimes(1);
        expect(repository.releaseLease).toHaveBeenNthCalledWith(1, ['v1']);
        expect(repository.releaseLease).toHaveBeenNthCalledWith(2, ['v2']);
        expect(repository.markFailed).not.toHaveBeenCalled();
    });

    it('treats an open circuit breaker as a back-off, not a failed row', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed()]);
        const breakerError = Object.assign(new Error('Breaker is open'), { code: 'EOPENBREAKER' });
        embeddingProvider.embed.mockRejectedValue(breakerError);

        // Act
        await runOnce();

        // Assert
        expect(repository.releaseLease).toHaveBeenCalledWith(['v1']);
        expect(repository.markFailed).not.toHaveBeenCalled();
    });
});
