import type { VocabEmbeddingRepository } from '../repositories';
import { EMBEDDING_MODELS, embeddingSpecId, type EmbeddingModelSpec } from '@/domains/ai/constants';
import type { EmbeddingModelState, EmbeddingModelStateService } from '@/domains/ai/services/embedding-model-state.service';
import { EmbeddingModelAdminService } from './embedding-model-admin.service';

const SERVING: EmbeddingModelSpec = EMBEDDING_MODELS[0];
const OTHER: EmbeddingModelSpec = {
    key: 'other-model-1024',
    provider: 'gemini',
    model: 'other-model',
    dimensions: 1024,
    collection: 'vocab_embeddings_other',
    scoreThreshold: 0.6,
};

function stateOf(serving: EmbeddingModelSpec, target: EmbeddingModelSpec): EmbeddingModelState {
    return { serving, target, stored: null };
}

describe('EmbeddingModelAdminService', () => {
    let stateService: { getState: jest.Mock; setTarget: jest.Mock };
    let repository: { countBuildProgress: jest.Mock };
    let service: EmbeddingModelAdminService;

    beforeEach(() => {
        stateService = {
            getState: jest.fn().mockResolvedValue(stateOf(SERVING, SERVING)),
            setTarget: jest.fn().mockResolvedValue(stateOf(SERVING, OTHER)),
        };
        repository = {
            countBuildProgress: jest.fn().mockResolvedValue({ total: 5, pending: 2, failing: 1 }),
        };
        service = new EmbeddingModelAdminService(stateService as unknown as EmbeddingModelStateService, repository as unknown as VocabEmbeddingRepository);
    });

    it('reports no build and no progress when serving and target are the same model', async () => {
        // Act
        const status = await service.getStatus();

        // Assert
        expect(status.isBuilding).toBe(false);
        expect(status.progress).toBeNull();
        expect(repository.countBuildProgress).not.toHaveBeenCalled();
    });

    it('reports the progress of the target model while a build runs', async () => {
        // Arrange
        stateService.getState.mockResolvedValue(stateOf(SERVING, OTHER));

        // Act
        const status = await service.getStatus();

        // Assert
        expect(repository.countBuildProgress).toHaveBeenCalledWith(embeddingSpecId(OTHER));
        expect(status.isBuilding).toBe(true);
        expect(status.progress).toEqual({ total: 5, pending: 2, failing: 1 });
    });

    it('lists every registered model with its key, provider, model name and dimensions', async () => {
        // Act
        const status = await service.getStatus();

        // Assert
        expect(status.models).toEqual(EMBEDDING_MODELS.map((spec) => ({ key: spec.key, provider: spec.provider, model: spec.model, dimensions: spec.dimensions })));
        expect(status.serving).toEqual({ key: SERVING.key, provider: SERVING.provider, model: SERVING.model, dimensions: SERVING.dimensions });
    });

    it('sets the target model and returns the status of the new state', async () => {
        // Act
        const status = await service.setTarget(OTHER.key);

        // Assert
        expect(stateService.setTarget).toHaveBeenCalledWith(OTHER.key);
        expect(status.target.key).toBe(OTHER.key);
        expect(status.isBuilding).toBe(true);
    });

    it('lets an unknown model key error from the state service pass through unchanged', async () => {
        // Arrange
        stateService.setTarget.mockRejectedValue(new Error('unknown model key'));

        // Act + Assert
        await expect(service.setTarget('no-such-model')).rejects.toThrow('unknown model key');
    });
});
