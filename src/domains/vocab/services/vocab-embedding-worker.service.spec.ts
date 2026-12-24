import type { ClaimedVocab, VocabEmbeddingRepository } from '../repositories';
import type { QdrantService } from './qdrant.service';
import { EMBEDDING_MODELS, embeddingSpecId, type EmbeddingModelSpec } from '@/domains/ai/constants';
import type { EmbeddingProvider } from '@/domains/ai/providers/embedding.provider';
import type { EmbeddingModelState, EmbeddingModelStateService } from '@/domains/ai/services/embedding-model-state.service';
import { toVocabPointId } from '@/domains/vocab/utils/vocab-point-id.util';
import { createHash } from 'node:crypto';
import { VocabEmbeddingWorkerService } from './vocab-embedding-worker.service';

const BASE_BACKOFF_MS = 60_000;
const TEXT = 'hola | hello';
const POINT_ID = toVocabPointId('v1');

function sha256(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

const SERVING: EmbeddingModelSpec = EMBEDDING_MODELS[0];
const OTHER: EmbeddingModelSpec = {
    key: 'other-model-1024',
    provider: 'gemini',
    model: 'other-model',
    dimensions: 1024,
    collection: 'vocab_embeddings_other',
    scoreThreshold: 0.6,
};
const SERVING_ID = embeddingSpecId(SERVING);
const OTHER_ID = embeddingSpecId(OTHER);
const TEXT_HASH = sha256(TEXT);

function stateOf(serving: EmbeddingModelSpec = SERVING, target: EmbeddingModelSpec = SERVING): EmbeddingModelState {
    return { serving, target, stored: null };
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
        markEmptied: jest.Mock;
        markFailed: jest.Mock;
        getAttempt: jest.Mock;
        releaseLease: jest.Mock;
        countBuildProgress: jest.Mock;
    };
    let embeddingProvider: { embed: jest.Mock };
    let qdrant: { upsert: jest.Mock; setPayload: jest.Mock; deleteByIds: jest.Mock };
    let embeddingModels: { getState: jest.Mock; promote: jest.Mock };
    let logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
    let requestWakeSpy: jest.SpyInstance;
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
            markEmptied: jest.fn().mockResolvedValue(undefined),
            markFailed: jest.fn().mockResolvedValue(undefined),
            getAttempt: jest.fn().mockResolvedValue(0),
            releaseLease: jest.fn().mockResolvedValue(undefined),
            countBuildProgress: jest.fn().mockResolvedValue({ total: 0, pending: 0, failing: 0 }),
        };
        embeddingProvider = { embed: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]) };
        qdrant = {
            upsert: jest.fn().mockResolvedValue(undefined),
            setPayload: jest.fn().mockResolvedValue(undefined),
            deleteByIds: jest.fn().mockResolvedValue(undefined),
        };
        embeddingModels = {
            getState: jest.fn().mockResolvedValue(stateOf()),
            promote: jest.fn().mockResolvedValue(true),
        };
        logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

        worker = new VocabEmbeddingWorkerService(
            repository as unknown as VocabEmbeddingRepository,
            embeddingProvider as unknown as EmbeddingProvider,
            qdrant as unknown as QdrantService,
            logger as unknown as ConstructorParameters<typeof VocabEmbeddingWorkerService>[3],
            embeddingModels as unknown as EmbeddingModelStateService,
        );
        // A full batch asks for another tick. The tests check that request, so the real timer is replaced.
        requestWakeSpy = jest.spyOn(worker, 'requestWake').mockImplementation(() => undefined);
    });

    it('deletes orphaned points from every registry collection and drops their state', async () => {
        // Arrange
        repository.findOrphans.mockResolvedValue(['v1']);

        // Act
        await runOnce();

        // Assert
        for (const spec of EMBEDDING_MODELS) {
            expect(qdrant.deleteByIds).toHaveBeenCalledWith(spec, [POINT_ID]);
        }
        expect(repository.deleteState).toHaveBeenCalledWith(['v1']);
    });

    it('removes the points of an empty-text vocab from every collection, marks it emptied, and skips the model', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ textSource: '   ', textTargets: [] })]);

        // Act
        await runOnce();

        // Assert
        for (const spec of EMBEDDING_MODELS) {
            expect(qdrant.deleteByIds).toHaveBeenCalledWith(spec, [POINT_ID]);
        }
        expect(repository.markEmptied).toHaveBeenCalledWith('v1', '1', SERVING_ID);
        expect(embeddingProvider.embed).not.toHaveBeenCalled();
        expect(qdrant.upsert).not.toHaveBeenCalled();
    });

    it('embeds a due vocab with the target model, upserts it, and records the new content hash', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ contentHash: 'stale-hash', embeddingSpec: SERVING_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledWith(TEXT, 'RETRIEVAL_DOCUMENT', SERVING);
        expect(qdrant.upsert).toHaveBeenCalledWith(SERVING, POINT_ID, [0.1, 0.2, 0.3], {
            vocabId: 'v1',
            userId: 'user-1',
            languageFolderId: 'folder-1',
        });
        expect(repository.markEmbedded).toHaveBeenCalledWith('v1', '1', TEXT_HASH, SERVING_ID);
    });

    it('skips the model when the text and the target model are unchanged, and syncs the folder payload', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ contentHash: TEXT_HASH, embeddingSpec: SERVING_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).not.toHaveBeenCalled();
        expect(qdrant.upsert).not.toHaveBeenCalled();
        expect(qdrant.setPayload).toHaveBeenCalledWith(SERVING, POINT_ID, { languageFolderId: 'folder-1' });
        expect(repository.markUnchanged).toHaveBeenCalledWith('v1', '1', SERVING_ID);
    });

    it('re-embeds with the target model when the text hash matches but the target model changed', async () => {
        // Arrange
        repository.claimDue.mockResolvedValue([claimed({ contentHash: TEXT_HASH, embeddingSpec: 'old-model:768:vocab_embeddings' })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledTimes(1);
        expect(embeddingProvider.embed).toHaveBeenCalledWith(TEXT, 'RETRIEVAL_DOCUMENT', SERVING);
    });

    it('during a build, embeds both models for an edited text and upserts both collections', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.claimDue.mockResolvedValue([claimed({ contentHash: 'stale-hash', embeddingSpec: SERVING_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledWith(TEXT, 'RETRIEVAL_DOCUMENT', SERVING);
        expect(embeddingProvider.embed).toHaveBeenCalledWith(TEXT, 'RETRIEVAL_DOCUMENT', OTHER);
        const payload = { vocabId: 'v1', userId: 'user-1', languageFolderId: 'folder-1' };
        expect(qdrant.upsert).toHaveBeenCalledWith(SERVING, POINT_ID, [0.1, 0.2, 0.3], payload);
        expect(qdrant.upsert).toHaveBeenCalledWith(OTHER, POINT_ID, [0.1, 0.2, 0.3], payload);
        expect(repository.markEmbedded).toHaveBeenCalledWith('v1', '1', TEXT_HASH, OTHER_ID);
    });

    it('during a build, embeds only the target model when the text is unchanged but the row is not on the target yet', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.claimDue.mockResolvedValue([claimed({ contentHash: TEXT_HASH, embeddingSpec: SERVING_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).toHaveBeenCalledTimes(1);
        expect(embeddingProvider.embed).toHaveBeenCalledWith(TEXT, 'RETRIEVAL_DOCUMENT', OTHER);
        expect(qdrant.upsert).toHaveBeenCalledTimes(1);
        expect(qdrant.upsert).toHaveBeenCalledWith(OTHER, POINT_ID, [0.1, 0.2, 0.3], expect.any(Object));
        expect(repository.markEmbedded).toHaveBeenCalledWith('v1', '1', TEXT_HASH, OTHER_ID);
    });

    it('during a build, syncs the folder on both collections when only the folder changed', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.claimDue.mockResolvedValue([claimed({ contentHash: TEXT_HASH, embeddingSpec: OTHER_ID })]);

        // Act
        await runOnce();

        // Assert
        expect(embeddingProvider.embed).not.toHaveBeenCalled();
        expect(qdrant.setPayload).toHaveBeenCalledWith(OTHER, POINT_ID, { languageFolderId: 'folder-1' });
        expect(qdrant.setPayload).toHaveBeenCalledWith(SERVING, POINT_ID, { languageFolderId: 'folder-1' });
        expect(repository.markUnchanged).toHaveBeenCalledWith('v1', '1', OTHER_ID);
    });

    it('writes no point when the second model fails, so the row stays due for a retry', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.claimDue.mockResolvedValue([claimed()]);
        embeddingProvider.embed.mockResolvedValueOnce([0.1]).mockRejectedValueOnce(new Error('boom'));

        // Act
        await runOnce();

        // Assert
        expect(qdrant.upsert).not.toHaveBeenCalled();
        expect(repository.markEmbedded).not.toHaveBeenCalled();
        expect(repository.markFailed).toHaveBeenCalledWith('v1', 'boom', 0, BASE_BACKOFF_MS);
    });

    it('promotes the target to serving when no row is pending', async () => {
        // Arrange
        const state = stateOf(SERVING, OTHER);
        embeddingModels.getState.mockResolvedValue(state);
        repository.countBuildProgress.mockResolvedValue({ total: 3, pending: 0, failing: 0 });

        // Act
        await runOnce();

        // Assert
        expect(repository.countBuildProgress).toHaveBeenCalledWith(OTHER_ID);
        expect(embeddingModels.promote).toHaveBeenCalledWith(state);
    });

    it('keeps the serving model until every row is built, even when some rows are failing', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.countBuildProgress.mockResolvedValue({ total: 3, pending: 2, failing: 1 });

        // Act
        await runOnce();

        // Assert
        expect(embeddingModels.promote).not.toHaveBeenCalled();
    });

    it('does not look at the build when serving and target are the same model', async () => {
        // Act
        await runOnce();

        // Assert
        expect(repository.countBuildProgress).not.toHaveBeenCalled();
        expect(embeddingModels.promote).not.toHaveBeenCalled();
    });

    it('asks for another tick soon when a full batch finished during a build', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.claimDue.mockResolvedValue(Array.from({ length: 20 }, (_, index) => claimed({ vocabId: `v${index}`, textSource: '   ', textTargets: [] })));

        // Act
        await runOnce();

        // Assert
        expect(requestWakeSpy).toHaveBeenCalledTimes(1);
        expect(repository.countBuildProgress).not.toHaveBeenCalled();
    });

    it('does not ask for another tick when a rate limit stopped the batch', async () => {
        // Arrange
        embeddingModels.getState.mockResolvedValue(stateOf(SERVING, OTHER));
        repository.claimDue.mockResolvedValue(Array.from({ length: 20 }, (_, index) => claimed({ vocabId: `v${index}` })));
        embeddingProvider.embed.mockRejectedValue(new Error('Rate limit exceeded'));

        // Act
        await runOnce();

        // Assert
        expect(requestWakeSpy).not.toHaveBeenCalled();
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
