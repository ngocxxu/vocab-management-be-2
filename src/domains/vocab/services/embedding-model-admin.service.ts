import { EMBEDDING_MODELS, embeddingSpecId, type EmbeddingModelSpec } from '@/domains/ai/constants';
import { EmbeddingModelStateService, type EmbeddingModelState } from '@/domains/ai/services/embedding-model-state.service';
import { Injectable } from '@nestjs/common';
import { type EmbeddingBuildProgress, VocabEmbeddingRepository } from '../repositories';

/** What the admin screen needs to name one model. */
export interface EmbeddingModelInfo {
    key: string;
    provider: string;
    model: string;
    dimensions: number;
}

/** The serving model, the admin's target, and how far the target build has got. */
export interface EmbeddingModelStatus {
    serving: EmbeddingModelInfo;
    target: EmbeddingModelInfo;
    isBuilding: boolean;
    /** Null when serving and target are the same model, because no build runs. */
    progress: EmbeddingBuildProgress | null;
    models: EmbeddingModelInfo[];
}

@Injectable()
export class EmbeddingModelAdminService {
    public constructor(
        private readonly embeddingModels: EmbeddingModelStateService,
        private readonly embeddingRepository: VocabEmbeddingRepository,
    ) {}

    public async getStatus(): Promise<EmbeddingModelStatus> {
        return this.toStatus(await this.embeddingModels.getState());
    }

    /** Cancel a build by setting the target back to the serving model. */
    public async setTarget(key: string): Promise<EmbeddingModelStatus> {
        return this.toStatus(await this.embeddingModels.setTarget(key));
    }

    private async toStatus(state: EmbeddingModelState): Promise<EmbeddingModelStatus> {
        const isBuilding = state.serving.key !== state.target.key;
        const progress = isBuilding ? await this.embeddingRepository.countBuildProgress(embeddingSpecId(state.target)) : null;

        return {
            serving: toInfo(state.serving),
            target: toInfo(state.target),
            isBuilding,
            progress,
            models: EMBEDDING_MODELS.map(toInfo),
        };
    }
}

function toInfo(spec: EmbeddingModelSpec): EmbeddingModelInfo {
    return { key: spec.key, provider: spec.provider, model: spec.model, dimensions: spec.dimensions };
}
