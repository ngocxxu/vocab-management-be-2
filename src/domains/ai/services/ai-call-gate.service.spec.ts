import Redis from 'ioredis';
import { clearDispatcherState } from '../testing/ai-dispatcher-test-kit';
import { AiCallGateService } from './ai-call-gate.service';

/** Runs only when REDIS_TEST_URL points at a Redis that can be cleared (`ai:*` keys are deleted before each test). */
const redisUrl = process.env.REDIS_TEST_URL;
const describeWithRedis = redisUrl ? describe : describe.skip;

const pause = async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeWithRedis('AiCallGateService (real Redis)', () => {
    let redis: Redis;
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), log: jest.fn() };

    const gateWith = (maxConcurrent: number, maxPerMinute = 600) => {
        const settings = { read: async () => Promise.resolve({ maxRunning: 4, maxConcurrent, maxPerMinute }) };

        return new AiCallGateService({ client: redis } as never, settings as never, logger as never);
    };

    beforeAll(() => {
        redis = new Redis(redisUrl as string);
    });

    afterAll(async () => {
        await clearDispatcherState(redis);
        redis.disconnect();
    });

    beforeEach(async () => {
        await clearDispatcherState(redis);
    });

    test('with 1 permit, a second call waits until the first call ends', async () => {
        // Arrange
        const gate = gateWith(1);
        const started: string[] = [];
        let finishFirst: (value: string) => void = () => undefined;
        const first = gate.run(5000, undefined, async () => {
            started.push('a');
            return new Promise<string>((resolve) => {
                finishFirst = resolve;
            });
        });
        const second = gate.run(5000, undefined, async () => {
            started.push('b');
            return Promise.resolve('b');
        });

        // Act: give the second call time to try for a permit
        await pause(300);

        // Assert
        expect(started).toEqual(['a']);

        finishFirst('a');
        await expect(first).resolves.toBe('a');
        await expect(second).resolves.toBe('b');
        expect(started).toEqual(['a', 'b']);
    });

    test('a call that fails gives its permit back, so the next call runs', async () => {
        // Arrange
        const gate = gateWith(1);

        // Act & Assert
        await expect(gate.run(5000, undefined, async () => Promise.reject(new Error('provider down')))).rejects.toThrow('provider down');
        await expect(gate.run(5000, undefined, async () => Promise.resolve('ok'))).resolves.toBe('ok');
    });
});
