import { ConfigService } from '@nestjs/config';
import { captureSentryException } from '../utils/sentry.util';
import { LoggerService } from './logger.service';
import { RedisPubSubService } from './redis-pub-sub.service';

jest.mock('../utils/sentry.util', () => ({ captureSentryException: jest.fn() }));

/** Lets the promise callbacks inside the service run before the assertions. */
async function flushPromises(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
}

function createService(subscriber: object): { service: RedisPubSubService; logger: { error: jest.Mock } } {
    const logger = { error: jest.fn(), info: jest.fn() };
    const service = new RedisPubSubService({} as ConfigService, logger as unknown as LoggerService);
    Object.assign(service, { subscriber });

    return { service, logger };
}

describe('RedisPubSubService command errors', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('logs and reports a failed SUBSCRIBE instead of leaving the rejection unhandled', async () => {
        // Arrange
        const subscriber = { subscribe: jest.fn().mockRejectedValue(new Error('boom')), unsubscribe: jest.fn() };
        const { service, logger } = createService(subscriber);

        // Act
        service.subscribe('chat:cancel', () => undefined);
        await flushPromises();

        // Assert
        expect(subscriber.subscribe).toHaveBeenCalledWith('chat:cancel');
        expect(logger.error).toHaveBeenCalledWith('PubSub subscribe failed: Error');
        expect(captureSentryException).toHaveBeenCalledTimes(1);
    });

    it('logs and reports a failed UNSUBSCRIBE when the last handler leaves', async () => {
        // Arrange
        const subscriber = { subscribe: jest.fn().mockResolvedValue(1), unsubscribe: jest.fn().mockRejectedValue(new Error('boom')) };
        const { service, logger } = createService(subscriber);
        const handler = (): void => undefined;
        service.subscribe('chat:cancel', handler);

        // Act
        service.unsubscribe('chat:cancel', handler);
        await flushPromises();

        // Assert
        expect(subscriber.unsubscribe).toHaveBeenCalledWith('chat:cancel');
        expect(logger.error).toHaveBeenCalledWith('PubSub unsubscribe failed: Error');
        expect(captureSentryException).toHaveBeenCalledTimes(1);
    });
});
