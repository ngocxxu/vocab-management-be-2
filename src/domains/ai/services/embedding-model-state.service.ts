import { ConfigService } from '@/domains/platform/config/services/config.service';
import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_EMBEDDING_KEY, EMBEDDING_MODELS, type EmbeddingModelSpec } from '../constants/embedding-spec.constant';
import { EmbeddingModelBadRequestException, EmbeddingModelConflictException } from '../exceptions';

/** The config key holding which model serves search and which model the worker is building. */
export const EMBEDDING_STATE_CONFIG_KEY = 'ai.embedding';

/** Injection token for the list of models. Production uses EMBEDDING_MODELS; tests pass their own list. */
export const EMBEDDING_MODEL_REGISTRY = Symbol('EMBEDDING_MODEL_REGISTRY');

/** The stored value: registry keys only, so a stored model always maps to a measured threshold. */
export type StoredEmbeddingState = { serving: string; target: string };

export type EmbeddingModelState = {
    /** The model search reads from. It changes only when a build finishes. */
    serving: EmbeddingModelSpec;
    /** The model the worker builds. It is the admin's choice. */
    target: EmbeddingModelSpec;
    /** The exact stored value this state was read from. Compare-and-set compares against it. Null when nothing is stored. */
    stored: StoredEmbeddingState | null;
};

/**
 * Reads and changes the serving and target embedding models. Every change is a compare-and-set on the stored value,
 * so two admins or two pods cannot overwrite each other silently.
 */
@Injectable()
export class EmbeddingModelStateService {
    public constructor(
        private readonly configService: ConfigService,
        @Inject(EMBEDDING_MODEL_REGISTRY) private readonly registry: readonly EmbeddingModelSpec[] = EMBEDDING_MODELS,
    ) {}

    public async getState(): Promise<EmbeddingModelState> {
        const raw = await this.configService.getConfig(null, EMBEDDING_STATE_CONFIG_KEY);

        if (raw === null || raw === undefined) {
            const defaultSpec = this.resolve(DEFAULT_EMBEDDING_KEY);
            return { serving: defaultSpec, target: defaultSpec, stored: null };
        }

        const stored = parseStored(raw);
        return { serving: this.resolve(stored.serving), target: this.resolve(stored.target), stored };
    }

    /** Sets the target. Choosing the serving model again cancels a build. Returns the state after the change. */
    public async setTarget(key: string): Promise<EmbeddingModelState> {
        if (!this.registry.some((model) => model.key === key)) {
            throw new EmbeddingModelBadRequestException(`Unknown embedding model "${key}"`);
        }

        const current = await this.getState();
        if (current.target.key === key) {
            return current;
        }

        const next: StoredEmbeddingState = { serving: current.serving.key, target: key };
        const saved = await this.configService.compareAndSetSystemConfig(EMBEDDING_STATE_CONFIG_KEY, current.stored, next);
        if (!saved) {
            throw new EmbeddingModelConflictException();
        }

        return this.getState();
    }

    /**
     * Makes the target the serving model. It writes only when the state the caller checked is still stored, so a target
     * changed during a build is never promoted by mistake. Returns false when nothing changed.
     */
    public async promote(checked: EmbeddingModelState): Promise<boolean> {
        if (checked.serving.key === checked.target.key) {
            return false;
        }

        const next: StoredEmbeddingState = { serving: checked.target.key, target: checked.target.key };
        return this.configService.compareAndSetSystemConfig(EMBEDDING_STATE_CONFIG_KEY, checked.stored, next);
    }

    private resolve(key: string): EmbeddingModelSpec {
        const spec = this.registry.find((model) => model.key === key);
        if (!spec) {
            throw new Error(`Stored embedding model "${key}" is not in the registry. Restore the model or switch to a registered one.`);
        }
        return spec;
    }
}

function parseStored(raw: unknown): StoredEmbeddingState {
    const value = raw as Partial<Record<keyof StoredEmbeddingState, unknown>> | null;
    if (typeof value !== 'object' || value === null || typeof value.serving !== 'string' || typeof value.target !== 'string') {
        throw new Error(`The ${EMBEDDING_STATE_CONFIG_KEY} config is not in the expected shape`);
    }
    return { serving: value.serving, target: value.target };
}
