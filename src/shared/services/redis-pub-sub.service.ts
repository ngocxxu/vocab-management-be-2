import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { describeError } from '../utils/error-description.util';
import { captureSentryException } from '../utils/sentry.util';
import { LoggerService } from './logger.service';

@Injectable()
export class RedisPubSubService implements OnModuleInit, OnModuleDestroy {
    private publisher: Redis;
    private subscriber: Redis;
    private readonly handlers = new Map<string, Set<(message: string) => void>>();

    public constructor(
        private readonly configService: ConfigService,
        private readonly logger: LoggerService,
    ) {}

    public async onModuleInit(): Promise<void> {
        const redisUrl = this.configService.getOrThrow<string>('redis.url');
        const opts = {
            lazyConnect: true,
            retryStrategy: (times: number) => Math.min(times * 50, 2000),
            maxRetriesPerRequest: null,
            enableReadyCheck: true,
        };

        this.publisher = new Redis(redisUrl, opts);
        this.subscriber = new Redis(redisUrl, opts);

        this.subscriber.on('message', (channel: string, message: string) => {
            const channelHandlers = this.handlers.get(channel);
            if (channelHandlers) {
                for (const handler of channelHandlers) {
                    handler(message);
                }
            }
        });

        this.publisher.on('error', (error: Error) => {
            this.logger.error(`PubSub publisher error: ${describeError(error)}`);
        });

        this.subscriber.on('error', (error: Error) => {
            this.logger.error(`PubSub subscriber error: ${describeError(error)}`);
        });

        await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
        this.logger.info('RedisPubSubService connected');
    }

    public async onModuleDestroy(): Promise<void> {
        await Promise.all([this.publisher.quit(), this.subscriber.quit()]);
        this.logger.info('RedisPubSubService disconnected');
    }

    public async publish(channel: string, payload: unknown): Promise<void> {
        await this.publisher.publish(channel, JSON.stringify(payload));
    }

    public subscribe(channel: string, handler: (message: string) => void): void {
        if (!this.handlers.has(channel)) {
            this.handlers.set(channel, new Set());
            void this.subscriber.subscribe(channel).catch((error: unknown) => this.logCommandError('subscribe', error));
        }
        this.handlers.get(channel)?.add(handler);
    }

    public unsubscribe(channel: string, handler?: (message: string) => void): void {
        const channelHandlers = this.handlers.get(channel);
        if (!channelHandlers) return;

        if (handler) {
            channelHandlers.delete(handler);
        } else {
            channelHandlers.clear();
        }

        if (channelHandlers.size === 0) {
            this.handlers.delete(channel);
            void this.subscriber.unsubscribe(channel).catch((error: unknown) => this.logCommandError('unsubscribe', error));
        }
    }

    public async subscribeOnce(channel: string, timeoutMs: number): Promise<string> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.unsubscribe(channel, handler);
                reject(new Error(`Timeout waiting for channel ${channel}`));
            }, timeoutMs);

            const handler = (message: string): void => {
                clearTimeout(timer);
                this.unsubscribe(channel, handler);
                resolve(message);
            };

            this.subscribe(channel, handler);
        });
    }

    /** A failed SUBSCRIBE or UNSUBSCRIBE is logged and reported. Left unhandled, it would crash the process. */
    private logCommandError(command: string, error: unknown): void {
        this.logger.error(`PubSub ${command} failed: ${describeError(error)}`);
        captureSentryException(error);
    }
}
