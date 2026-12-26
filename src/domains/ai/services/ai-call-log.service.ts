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

    /** Daily at 03:20, before the purge at 03:30. Each app instance may run it: each day's row is overwritten with the same totals. */
    @Cron('20 3 * * *', { name: 'ai-call-log-rollup' })
    public async rollupOnSchedule(): Promise<void> {
        try {
            const written = await this.rollupRecentDays();
            this.logger.info(`ai_call_log rollup: wrote ${written} daily rows for the last ${AI_CALL_LOG.ROLLUP_LOOKBACK_DAYS} days`);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`ai_call_log rollup failed: ${message}`);
            captureSentryException(error);
        }
    }

    /** Mean latency of the last `limit` successful calls, or null when none. */
    public async recentOkLatencyAverageMs(limit: number): Promise<number | null> {
        return this.repository.recentOkLatencyAverageMs(limit);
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

    /** Rolls up each complete UTC day in the lookback window, yesterday first. Returns the number of rows written. */
    public async rollupRecentDays(now: Date = new Date()): Promise<number> {
        let written = 0;
        for (let daysAgo = 1; daysAgo <= AI_CALL_LOG.ROLLUP_LOOKBACK_DAYS; daysAgo++) {
            const day = new Date(now.getTime() - daysAgo * MS_PER_DAY).toISOString().slice(0, 10);
            written += await this.repository.upsertDailyRollup(day);
        }
        return written;
    }
}
