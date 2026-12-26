import { LoggerService, RedisService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
    AI_CALL_DEFAULT_TIMEOUT_MS,
    AI_CALL_PERMIT_MARGIN_MS,
    AI_CALL_WAITER_STALE_MS,
    AI_CALL_WAIT_POLL_MS,
    AI_DISPATCH_KEYS,
    AI_RPM_WINDOW_MS,
} from '../constants/ai-dispatch.constant';
import { AiDispatchSettingsService } from './ai-dispatch-settings.service';
import { ACQUIRE_PERMIT_SCRIPT, RPM_SCRIPT } from './ai-dispatch.scripts';

const sleep = async (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Every provider call passes here. It takes one of N permits (FIFO), waits for a free slot under the RPM limit, runs the call
 * and returns the permit in `finally`. A permit expires after its call timeout plus a margin, so a crashed process cannot hold one.
 */
@Injectable()
export class AiCallGateService {
    public constructor(
        private readonly redisService: RedisService,
        private readonly settings: AiDispatchSettingsService,
        private readonly logger: LoggerService,
    ) {}

    /**
     * Runs one provider call under the gate. `signal` (the caller's) stops the wait: a cancelled job does not keep waiting
     * for a permit or an RPM slot.
     */
    public async run<T>(timeoutMs: number | undefined, signal: AbortSignal | undefined, invoke: () => Promise<T>): Promise<T> {
        const limits = await this.settings.read();
        const ticket = randomUUID();
        const permitMs = (timeoutMs ?? AI_CALL_DEFAULT_TIMEOUT_MS) + AI_CALL_PERMIT_MARGIN_MS;

        await this.acquirePermit(ticket, permitMs, limits.maxConcurrent, signal);
        try {
            await this.reserveRpmSlot(ticket, limits.maxPerMinute, AI_RPM_WINDOW_MS, signal);
            return await invoke();
        } finally {
            await this.redisService.client.zrem(AI_DISPATCH_KEYS.holders, ticket);
        }
    }

    /** Waits, in arrival order, until fewer than `maxConcurrent` permits are held, then takes one. */
    public async acquirePermit(ticket: string, permitMs: number, maxConcurrent: number, signal?: AbortSignal): Promise<void> {
        for (;;) {
            const now = Date.now();
            const taken = await this.redisService.client.eval(
                ACQUIRE_PERMIT_SCRIPT,
                2,
                AI_DISPATCH_KEYS.holders,
                AI_DISPATCH_KEYS.waiting,
                String(now),
                String(now + permitMs),
                ticket,
                String(maxConcurrent),
                String(now - AI_CALL_WAITER_STALE_MS),
            );
            if (Number(taken) === 1) {
                return;
            }
            await this.waitOrAbort(ticket, AI_CALL_WAIT_POLL_MS, signal);
        }
    }

    /** Records one call start in the sliding window, waiting until the window has room. */
    public async reserveRpmSlot(member: string, maxPerMinute: number, windowMs: number, signal?: AbortSignal): Promise<void> {
        for (;;) {
            const waitMs = Number(await this.redisService.client.eval(RPM_SCRIPT, 1, AI_DISPATCH_KEYS.rpm, String(Date.now()), String(windowMs), String(maxPerMinute), member));
            if (waitMs === 0) {
                return;
            }
            this.logger.info(`AI call waits ${waitMs}ms for the per-minute limit`);
            await this.waitOrAbort(member, Math.min(waitMs, AI_CALL_WAIT_POLL_MS * 10), signal);
        }
    }

    /** Sleeps, or stops at once when the caller aborted: the waiter leaves the queue and the abort reason is thrown. */
    private async waitOrAbort(ticket: string, ms: number, signal?: AbortSignal): Promise<void> {
        if (signal?.aborted) {
            await this.redisService.client.zrem(AI_DISPATCH_KEYS.waiting, ticket);
            throw signal.reason;
        }
        await sleep(ms);
    }
}
