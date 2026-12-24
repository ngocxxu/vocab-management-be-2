import { LoggerService } from '@/shared';
import { captureSentryException } from '@/shared/utils/sentry.util';
import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AI_CALL_LOG } from '../constants/ai-call-log.constant';
import { AiCallLogInput, AiCallLogRepository } from '../repositories/ai-call-log.repository';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class AiCallLogService {
    public constructor(
        private readonly repository: AiCallLogRepository,
        private readonly logger: LoggerService,
    ) {}

    /** Daily at 03:30. Each app instance may run it: the delete is idempotent, so a second run deletes nothing new. */
    @Cron('30 3 * * *', { name: 'ai-call-log-purge' })
    public async purgeOnSchedule(): Promise<void> {
        try {
            const deleted = await this.purgeExpired();
            this.logger.info(`ai_call_log purge: deleted ${deleted} rows older than ${AI_CALL_LOG.RETENTION_DAYS} days`);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`ai_call_log purge failed: ${message}`);
            captureSentryException(error);
        }
    }

    /** Fire and forget. A failed write is logged and reported, and never fails the AI call it describes. */
    public record(entry: AiCallLogInput): void {
        void this.repository.create(entry).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`Could not write an ai_call_log row: ${message}`);
            captureSentryException(error);
        });
    }

    /** Deletes the rows older than the retention window. Returns how many were deleted. */
    public async purgeExpired(now: Date = new Date()): Promise<number> {
        const cutoff = new Date(now.getTime() - AI_CALL_LOG.RETENTION_DAYS * MS_PER_DAY);
        return this.repository.deleteCreatedBefore(cutoff);
    }
}
