import { LoggerService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { AI_CALL_LOG, EMBEDDING_CALL_TASK_VALUES, EmbeddingCallTask } from '../constants/ai-call-log.constant';
import { AiProviderType } from '../constants/ai-provider.constant';
import { AI_TASK_KIND, AI_TASK_VALUES, AiTask, AiTaskKind } from '../constants/ai-task.constant';
import { AiCallLogRepository, AiCallUsageRow } from '../repositories/ai-call-log.repository';
import { AiTaskOverride } from '../utils/ai-task-override.util';
import { AiTaskResolver, AiTaskSource } from './ai-task-resolver.service';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface AiTaskUsage {
    provider: string;
    model: string;
    calls: number;
    ok: number;
    timeout: number;
    cancelled: number;
    rejected: number;
    error: number;
    /** ok / calls, from 0 to 1. Null when there are no calls. */
    successRate: number | null;
    latencyP50Ms: number | null;
    latencyP95Ms: number | null;
    lastUsedAt: string;
}

export interface AiTaskSummary {
    task: AiTask;
    kind: AiTaskKind;
    /** The task's own override, or null when it uses the defaults. */
    configured: AiTaskOverride | null;
    /** What the task uses now. Null when its provider cannot be created, for example when its API key is not set. */
    effective: { provider: AiProviderType; model: string; source: AiTaskSource } | null;
    usage: AiTaskUsage[];
}

/** An embedding task's calls. Its model is chosen in the embedding model registry, not by an ai.task.* setting. */
export interface AiEmbeddingTaskSummary {
    task: EmbeddingCallTask;
    usage: AiTaskUsage[];
}

export interface AiTaskSummaryResult {
    days: number;
    since: string;
    tasks: AiTaskSummary[];
    embeddings: AiEmbeddingTaskSummary[];
}

/**
 * Admin view: which provider and model each AI task uses, and how its calls ended. It reads every user's rows,
 * so only an admin endpoint may call it.
 */
@Injectable()
export class AiTaskSummaryService {
    public constructor(
        private readonly resolver: AiTaskResolver,
        private readonly repository: AiCallLogRepository,
        private readonly logger: LoggerService,
    ) {}

    public async summarize(days: number = AI_CALL_LOG.DEFAULT_SUMMARY_DAYS, now: Date = new Date()): Promise<AiTaskSummaryResult> {
        const since = new Date(now.getTime() - days * MS_PER_DAY);
        const rows = await this.repository.summarizeSince(since);
        const tasks = await Promise.all(AI_TASK_VALUES.map(async (task) => this.describeTask(task, rows)));
        const embeddings = EMBEDDING_CALL_TASK_VALUES.map((task) => ({ task, usage: rows.filter((row) => row.task === task).map(toUsage) }));

        return { days, since: since.toISOString(), tasks, embeddings };
    }

    private async describeTask(task: AiTask, rows: AiCallUsageRow[]): Promise<AiTaskSummary> {
        return {
            task,
            kind: AI_TASK_KIND[task],
            configured: await this.resolver.readOverride(task),
            effective: await this.describeEffective(task),
            usage: rows.filter((row) => row.task === task).map(toUsage),
        };
    }

    private async describeEffective(task: AiTask): Promise<AiTaskSummary['effective']> {
        try {
            const target = await this.resolver.resolve(task);
            return { provider: target.providerType, model: await this.resolver.readModelName(task, target), source: target.source };
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.warn(`Cannot resolve the provider of task ${task}: ${message}`);
            return null;
        }
    }
}

function toUsage(row: AiCallUsageRow): AiTaskUsage {
    return {
        provider: row.provider,
        model: row.model,
        calls: row.calls,
        ok: row.ok,
        timeout: row.timeout,
        cancelled: row.cancelled,
        rejected: row.rejected,
        error: row.error,
        successRate: row.calls > 0 ? row.ok / row.calls : null,
        latencyP50Ms: row.latencyP50Ms,
        latencyP95Ms: row.latencyP95Ms,
        lastUsedAt: row.lastUsedAt.toISOString(),
    };
}
