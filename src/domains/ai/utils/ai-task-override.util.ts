import { AiProviderType, isAiProviderType } from '../constants/ai-provider.constant';

/** A task's own provider and model, from the system config `ai.task.<task>`. */
export interface AiTaskOverride {
    provider: AiProviderType;
    model: string;
}

/** Reads a stored override. Returns undefined when the value is not a complete, valid override. */
export function parseAiTaskOverride(value: unknown): AiTaskOverride | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
    }

    const { provider, model } = value as { provider?: unknown; model?: unknown };
    if (typeof provider !== 'string' || !isAiProviderType(provider)) {
        return undefined;
    }
    if (typeof model !== 'string' || model.trim().length === 0) {
        return undefined;
    }

    return { provider, model: model.trim() };
}
