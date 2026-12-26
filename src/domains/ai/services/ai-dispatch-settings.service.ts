import { ConfigService } from '@/domains/platform/config';
import { LoggerService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { AI_DISPATCH_DEFAULTS, AI_DISPATCH_LIMIT_KEYS, AI_DISPATCH_LIMIT_RANGES } from '../constants/ai-dispatch.constant';

export interface AiDispatchLimits {
    /** Jobs running at once, all users, all AI queues (M). */
    maxRunning: number;
    /** Provider calls in flight at once (N). */
    maxConcurrent: number;
    /** Provider calls that may start in any 60-second window (RPM). */
    maxPerMinute: number;
}

/**
 * Reads the three admin limits from system config. A missing or invalid value falls back to its default, so a bad admin
 * value never stops the queue. Each read is one query per key; changes apply to the next dispatch or call.
 */
@Injectable()
export class AiDispatchSettingsService {
    public constructor(
        private readonly configService: ConfigService,
        private readonly logger: LoggerService,
    ) {}

    public async read(): Promise<AiDispatchLimits> {
        const [maxRunning, maxConcurrent, maxPerMinute] = await Promise.all([this.readLimit('maxRunning'), this.readLimit('maxConcurrent'), this.readLimit('maxPerMinute')]);
        return { maxRunning, maxConcurrent, maxPerMinute };
    }

    private async readLimit(name: keyof AiDispatchLimits): Promise<number> {
        const key = AI_DISPATCH_LIMIT_KEYS[name];
        const value: unknown = await this.configService.getConfig(null, key);
        const { min, max } = AI_DISPATCH_LIMIT_RANGES[name];

        if (value === null || value === undefined) {
            return AI_DISPATCH_DEFAULTS[name];
        }

        if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
            this.logger.warn(`Ignoring invalid ${key} setting; using the default ${AI_DISPATCH_DEFAULTS[name]}`);
            return AI_DISPATCH_DEFAULTS[name];
        }

        return value;
    }
}
