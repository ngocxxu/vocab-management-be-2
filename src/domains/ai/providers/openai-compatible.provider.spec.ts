import type { LoggerService } from '@/shared/services/logger.service';
import axios from 'axios';
import { OpenAiCompatibleProvider } from './openai-compatible.provider';

/** Minimal concrete provider: exposes the guarded POST so the test can call it. */
class TestProvider extends OpenAiCompatibleProvider {
    protected readonly apiKey = 'test-key';
    protected readonly chatUrl = 'https://provider.test/v1/chat/completions';
    protected readonly logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as LoggerService;

    public async send(): Promise<unknown> {
        return this.postGuarded(this.chatUrl, { messages: [] }, {});
    }

    public async getChatModelName(): Promise<string> {
        const name = await Promise.resolve('test-model');
        return name;
    }

    protected async getModelName(): Promise<string> {
        const name = await Promise.resolve('test-model');
        return name;
    }

    protected handleApiError(): void {
        // Errors are asserted by the tests, not handled here.
    }
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('OpenAiCompatibleProvider.postGuarded', () => {
    it('gives every request a timeout signal', async () => {
        // Arrange
        const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: {} });
        const provider = new TestProvider();

        // Act
        await provider.send();

        // Assert
        const config = post.mock.calls[0]?.[2] as { signal?: AbortSignal };
        expect(config.signal).toBeInstanceOf(AbortSignal);
    });

    it('stops sending requests once the breaker opens after repeated server errors', async () => {
        // Arrange: five failures in a row open the circuit (volume threshold 5, error rate 50%).
        const serverError = Object.assign(new Error('upstream down'), { response: { status: 503 } });
        const post = jest.spyOn(axios, 'post').mockRejectedValue(serverError);
        const provider = new TestProvider();
        for (let i = 0; i < 5; i++) {
            await expect(provider.send()).rejects.toThrow('upstream down');
        }
        const callsBeforeOpen = post.mock.calls.length;

        // Act
        await expect(provider.send()).rejects.toThrow();

        // Assert: the open breaker fails fast and does not reach the provider
        expect(post.mock.calls.length).toBe(callsBeforeOpen);
    });
});
