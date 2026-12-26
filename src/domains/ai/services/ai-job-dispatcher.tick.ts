import { captureSentryException, LoggerService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { AI_DISPATCH_TICK_MS } from '../constants/ai-dispatch.constant';
import { AiJobDispatcherService } from './ai-job-dispatcher.service';

/** Runs the dispatcher's recovery every 30 seconds (see AiJobDispatcherService.recover). Each run is atomic, so repeats are harmless. */
@Injectable()
export class AiJobDispatcherTick {
    public constructor(
        private readonly dispatcher: AiJobDispatcherService,
        private readonly logger: LoggerService,
    ) {}

    @Interval('ai-job-dispatcher-tick', AI_DISPATCH_TICK_MS)
    public async tick(): Promise<void> {
        try {
            await this.dispatcher.recover();
        } catch (error: unknown) {
            // @Interval does not await this method, so a rejection here would be lost. Log it and report it.
            this.logger.error(`AI dispatcher tick failed: ${error instanceof Error ? error.message : String(error)}`);
            captureSentryException(error);
        }
    }
}
