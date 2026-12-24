import type { ConfigService } from '@/domains/platform/config/services/config.service';
import { DEFAULT_EMBEDDING_KEY, EMBEDDING_MODELS, type EmbeddingModelSpec } from '../constants/embedding-spec.constant';
import { EmbeddingModelBadRequestException, EmbeddingModelConflictException } from '../exceptions';
import { EMBEDDING_STATE_CONFIG_KEY, EmbeddingModelStateService } from './embedding-model-state.service';

const OTHER: EmbeddingModelSpec = {
    key: 'test-embedding-1536',
    provider: 'gemini',
    model: 'test-embedding-model',
    dimensions: 1536,
    collection: 'vocab_embeddings_test_1536',
    scoreThreshold: 0.7,
};

const REGISTRY: readonly EmbeddingModelSpec[] = [...EMBEDDING_MODELS, OTHER];

describe('EmbeddingModelStateService', () => {
    let config: { getConfig: jest.Mock; compareAndSetSystemConfig: jest.Mock };
    let service: EmbeddingModelStateService;

    beforeEach(() => {
        config = {
            getConfig: jest.fn().mockResolvedValue(null),
            compareAndSetSystemConfig: jest.fn().mockResolvedValue(true),
        };
        service = new EmbeddingModelStateService(config as unknown as ConfigService, REGISTRY);
    });

    it('uses the default model for serving and target when nothing is stored', async () => {
        const state = await service.getState();

        expect(state.serving.key).toBe(DEFAULT_EMBEDDING_KEY);
        expect(state.target.key).toBe(DEFAULT_EMBEDDING_KEY);
        expect(state.stored).toBeNull();
        expect(config.getConfig).toHaveBeenCalledWith(null, EMBEDDING_STATE_CONFIG_KEY);
    });

    it('reads serving and target from the stored value', async () => {
        config.getConfig.mockResolvedValue({ serving: DEFAULT_EMBEDDING_KEY, target: OTHER.key });

        const state = await service.getState();

        expect(state.serving.key).toBe(DEFAULT_EMBEDDING_KEY);
        expect(state.target.key).toBe(OTHER.key);
    });

    it('fails loudly when the stored value names a model that is not registered', async () => {
        config.getConfig.mockResolvedValue({ serving: 'removed-model', target: DEFAULT_EMBEDDING_KEY });

        await expect(service.getState()).rejects.toThrow('removed-model');
    });

    it('refuses a target that is not in the registry, without writing', async () => {
        await expect(service.setTarget('unknown-model')).rejects.toBeInstanceOf(EmbeddingModelBadRequestException);

        expect(config.compareAndSetSystemConfig).not.toHaveBeenCalled();
    });

    it('does nothing when the chosen target is already the target', async () => {
        await service.setTarget(DEFAULT_EMBEDDING_KEY);

        expect(config.compareAndSetSystemConfig).not.toHaveBeenCalled();
    });

    it('stores a new target with compare-and-set on the value it just read', async () => {
        await service.setTarget(OTHER.key);

        expect(config.compareAndSetSystemConfig).toHaveBeenCalledWith(EMBEDDING_STATE_CONFIG_KEY, null, {
            serving: DEFAULT_EMBEDDING_KEY,
            target: OTHER.key,
        });
    });

    it('turns a lost race into a conflict instead of overwriting the other change', async () => {
        config.compareAndSetSystemConfig.mockResolvedValue(false);

        await expect(service.setTarget(OTHER.key)).rejects.toBeInstanceOf(EmbeddingModelConflictException);
    });

    it('cancels a build by pointing target back at serving', async () => {
        const stored = { serving: DEFAULT_EMBEDDING_KEY, target: OTHER.key };
        config.getConfig.mockResolvedValue(stored);

        await service.setTarget(DEFAULT_EMBEDDING_KEY);

        expect(config.compareAndSetSystemConfig).toHaveBeenCalledWith(EMBEDDING_STATE_CONFIG_KEY, stored, {
            serving: DEFAULT_EMBEDDING_KEY,
            target: DEFAULT_EMBEDDING_KEY,
        });
    });

    it('promotes the target to serving, compare-and-set on the state the caller checked', async () => {
        const stored = { serving: DEFAULT_EMBEDDING_KEY, target: OTHER.key };
        config.getConfig.mockResolvedValue(stored);
        const state = await service.getState();

        const promoted = await service.promote(state);

        expect(promoted).toBe(true);
        expect(config.compareAndSetSystemConfig).toHaveBeenCalledWith(EMBEDDING_STATE_CONFIG_KEY, stored, {
            serving: OTHER.key,
            target: OTHER.key,
        });
    });

    it('does not promote when serving already equals target', async () => {
        const state = await service.getState();

        expect(await service.promote(state)).toBe(false);
        expect(config.compareAndSetSystemConfig).not.toHaveBeenCalled();
    });

    it('reports a failed promotion when another pod changed the value first', async () => {
        config.getConfig.mockResolvedValue({ serving: DEFAULT_EMBEDDING_KEY, target: OTHER.key });
        config.compareAndSetSystemConfig.mockResolvedValue(false);
        const state = await service.getState();

        expect(await service.promote(state)).toBe(false);
    });
});
