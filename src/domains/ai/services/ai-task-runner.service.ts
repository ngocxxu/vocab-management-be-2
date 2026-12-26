import type { AiCallOptions, IAiProvider } from '../providers/ai-provider.interface';
import { LoggerService } from '@/shared';
import { Injectable } from '@nestjs/common';
import type { AiCallStatus } from '@prisma/client';
import { AiTask } from '../constants/ai-task.constant';
import { abortedCallStatus, classifyAiCallError } from '../utils/ai-call-status.util';
import { AiCallGateService } from './ai-call-gate.service';
import { AiCallLogService } from './ai-call-log.service';
import { AiTaskResolver } from './ai-task-resolver.service';

/** What one AI call gets: the provider, the options to pass it, and the model that answers (for the log). */
export interface AiCallTarget {
    provider: IAiProvider;
    /** The caller's signal and deadline, plus the task's model override when it has one. */
    options: AiCallOptions & { model?: string };
    model: string;
}

/**
 * Runs one provider call for an AI task and records how it ended in ai_call_log.
 * A call whose signal was aborted is never OK, even if the provider returned a reply. The caller had already given up,
 * so the call throws the abort reason, and the log says TIMEOUT or CANCELLED.
 */
@Injectable()
export class AiTaskRunner {
    public constructor(
        private readonly resolver: AiTaskResolver,
        private readonly callLog: AiCallLogService,
        private readonly logger: LoggerService,
        private readonly gate: AiCallGateService,
    ) {}

    public async run<T>(task: AiTask, userId: string | undefined, call: AiCallOptions, invoke: (target: AiCallTarget) => Promise<T>): Promise<T> {
        const startedAt = Date.now();
        let providerType = 'unknown';
        let model = 'unknown';
        let status: AiCallStatus | undefined;

        try {
            const resolved = await this.resolver.resolve(task, userId);
            providerType = resolved.providerType;
            model = await this.resolver.readModelName(task, resolved, userId);
            // A call whose caller already gave up is not sent at all.
            if (call.signal?.aborted) {
                throw call.signal.reason;
            }

            // Every provider call takes a permit and an RPM slot (ai-call-gate). The caller's signal stops that wait.
            const result = await this.gate.run(call.timeoutMs, call.signal, async () =>
                invoke({
                    provider: resolved.provider,
                    options: { signal: call.signal, timeoutMs: call.timeoutMs, model: resolved.model },
                    model,
                }),
            );
            if (call.signal?.aborted) {
                status = abortedCallStatus(call.signal);
                throw call.signal.reason;
            }

            status = 'OK';
            return result;
        } catch (error: unknown) {
            status ??= classifyAiCallError(error, call.signal);
            throw error;
        } finally {
            const finalStatus = status ?? 'ERROR';
            const latencyMs = Date.now() - startedAt;
            this.callLog.record({ task, provider: providerType, model, status: finalStatus, latencyMs });
            if (finalStatus !== 'OK') {
                // Only the status and names are logged. An error message can quote the student's answer.
                this.logger.warn(`AI call ${finalStatus.toLowerCase()}: task=${task} provider=${providerType} model=${model} latencyMs=${latencyMs}`);
            }
        }
    }
}
