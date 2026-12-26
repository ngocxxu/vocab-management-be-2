import { ConfigModule } from '@/domains/platform/config/config.module';
import { Module } from '@nestjs/common';
import { AiProviderFactory } from './providers/ai-provider.factory';
import { AiCallLogRepository } from './repositories/ai-call-log.repository';
import { AiCallGateService } from './services/ai-call-gate.service';
import { AiCallLogService } from './services/ai-call-log.service';
import { AiDispatchSettingsService } from './services/ai-dispatch-settings.service';
import { AiTaskResolver } from './services/ai-task-resolver.service';
import { AiTaskRunner } from './services/ai-task-runner.service';
import { AiTaskSummaryService } from './services/ai-task-summary.service';

/**
 * The AI call layer: provider choice, per-task routing, the call log and its summary. It is its own module so the
 * catalog (SubjectModule) can use it without importing the whole AI domain.
 */
@Module({
    imports: [ConfigModule],
    providers: [AiProviderFactory, AiCallLogRepository, AiCallLogService, AiTaskResolver, AiDispatchSettingsService, AiCallGateService, AiTaskRunner, AiTaskSummaryService],
    exports: [AiProviderFactory, AiCallLogService, AiDispatchSettingsService, AiCallGateService, AiTaskRunner, AiTaskSummaryService],
})
export class AiCallModule {}
