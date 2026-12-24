import type { IAiProvider } from '../providers/ai-provider.interface';
import { ConfigService } from '@/domains/platform/config/services';
import { LoggerService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { AiProviderType } from '../constants/ai-provider.constant';
import { AI_TASK_KIND, AiTask, aiTaskConfigKey } from '../constants/ai-task.constant';
import { AiProviderFactory, AiProviderSource } from '../providers/ai-provider.factory';
import { AiTaskOverride, parseAiTaskOverride } from '../utils/ai-task-override.util';

/** Where a task's provider comes from: its own override (`task`), its kind's legacy key, or ai.provider. */
export type AiTaskSource = 'task' | AiProviderSource;

export interface ResolvedAiTarget {
    provider: IAiProvider;
    providerType: AiProviderType;
    /** Set only when the task has its own model. Without it, the provider reads its configured model. */
    model?: string;
    source: AiTaskSource;
}

@Injectable()
export class AiTaskResolver {
    public constructor(
        private readonly providerFactory: AiProviderFactory,
        private readonly configService: ConfigService,
        private readonly logger: LoggerService,
    ) {}

    /** The task's own override from system config, or null. A stored value that is not valid is ignored with a warning. */
    public async readOverride(task: AiTask): Promise<AiTaskOverride | null> {
        const stored = await this.configService.getConfig(null, aiTaskConfigKey(task));
        if (stored === null || stored === undefined) {
            return null;
        }

        const override = parseAiTaskOverride(stored);
        if (!override) {
            this.logger.warn(`Invalid ${aiTaskConfigKey(task)} value, ignoring it`);
        }

        return override ?? null;
    }

    public async resolve(task: AiTask, userId?: string): Promise<ResolvedAiTarget> {
        const override = await this.readOverride(task);
        if (override) {
            return {
                provider: this.providerFactory.getProviderByType(override.provider),
                providerType: override.provider,
                model: override.model,
                source: 'task',
            };
        }

        const { providerType, source } = await this.providerFactory.resolveProviderType(AI_TASK_KIND[task], userId);
        return { provider: this.providerFactory.getProviderByType(providerType), providerType, source };
    }

    /** The model that answers the call. A failed lookup returns `unknown`: the name is only used for the log. */
    public async readModelName(task: AiTask, target: ResolvedAiTarget, userId?: string): Promise<string> {
        if (target.model) {
            return target.model;
        }

        try {
            const kind = AI_TASK_KIND[task];
            if (kind === 'chat') {
                return await target.provider.getChatModelName(userId);
            }
            if (kind === 'audio') {
                return await target.provider.getAudioModelName(userId);
            }
            return await target.provider.getModelName(userId);
        } catch {
            return 'unknown';
        }
    }
}
