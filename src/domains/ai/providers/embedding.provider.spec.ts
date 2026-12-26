import type { AiCallGateService } from '../services/ai-call-gate.service';
import type { AiCallLogService } from '../services/ai-call-log.service';
import { EMBEDDING_MODELS, type EmbeddingModelSpec } from '@/domains/ai/constants';
import type { LoggerService } from '@/shared';
import { GoogleGenerativeAI, SingleRequestOptions } from '@google/generative-ai';
import { AiCallTimeoutError } from '../utils/ai-job.util';
import { EMBED_TIMEOUT_MS, EmbeddingProvider } from './embedding.provider';

const SERVING = EMBEDDING_MODELS[0];
const OTHER: EmbeddingModelSpec = {
    key: 'other-model-1536',
    provider: 'gemini',
    model: 'other-embedding-model',
    dimensions: 1536,
    collection: 'vocab_embeddings_other',
    scoreThreshold: 0.7,
};

describe('EmbeddingProvider call log', () => {
    const originalApiKey = process.env.GEMINI_API_KEY;
    let record: jest.Mock;
    let embedContent: jest.Mock;
    let getGenerativeModel: jest.SpyInstance;
    let logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock; debug: jest.Mock };

    // The gate is a pass-through here. The gate itself has its own tests.
    const gate = { run: jest.fn(async (_timeoutMs: number | undefined, _signal: AbortSignal | undefined, invoke: () => Promise<unknown>) => invoke()) };
    const createProvider = (): EmbeddingProvider =>
        new EmbeddingProvider({ record } as unknown as AiCallLogService, logger as unknown as LoggerService, gate as unknown as AiCallGateService);

    beforeEach(() => {
        process.env.GEMINI_API_KEY = 'test-key';
        record = jest.fn();
        embedContent = jest.fn();
        logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        getGenerativeModel = jest.spyOn(GoogleGenerativeAI.prototype, 'getGenerativeModel').mockReturnValue({
            embedContent,
        } as unknown as ReturnType<GoogleGenerativeAI['getGenerativeModel']>);
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        if (originalApiKey === undefined) {
            delete process.env.GEMINI_API_KEY;
        } else {
            process.env.GEMINI_API_KEY = originalApiKey;
        }
    });

    it('takes a call gate permit for every embedding, so the global limits cover it', async () => {
        // Arrange
        embedContent.mockResolvedValue({ embedding: { values: [0.1] } });
        gate.run.mockClear();

        // Act
        await createProvider().embed('hola | hello', 'RETRIEVAL_QUERY', SERVING);

        // Assert
        expect(gate.run).toHaveBeenCalledTimes(1);
        expect(gate.run).toHaveBeenCalledWith(EMBED_TIMEOUT_MS, undefined, expect.any(Function));
    });

    it('records an OK document embedding under the vocab-embedding task', async () => {
        embedContent.mockResolvedValue({ embedding: { values: [0.1, 0.2] } });

        await expect(createProvider().embed('hola | hello', 'RETRIEVAL_DOCUMENT', SERVING)).resolves.toEqual([0.1, 0.2]);

        expect(record).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
            task: 'vocab-embedding',
            provider: 'gemini',
            model: SERVING.model,
            status: 'OK',
            latencyMs: expect.any(Number),
        });
    });

    it('records a query embedding under the vocab-search-embedding task', async () => {
        embedContent.mockResolvedValue({ embedding: { values: [0.3] } });

        await createProvider().embed('tired', 'RETRIEVAL_QUERY', SERVING);

        expect(record).toHaveBeenCalledWith(expect.objectContaining({ task: 'vocab-search-embedding', status: 'OK' }));
    });

    it('calls the model and the dimensions of the spec it is given', async () => {
        embedContent.mockResolvedValue({ embedding: { values: [0.1] } });

        await createProvider().embed('hola', 'RETRIEVAL_DOCUMENT', OTHER);

        expect(getGenerativeModel).toHaveBeenCalledWith({ model: OTHER.model });
        expect(embedContent.mock.calls[0][0]).toMatchObject({ outputDimensionality: OTHER.dimensions });
        expect(record).toHaveBeenCalledWith(expect.objectContaining({ model: OTHER.model }));
    });

    it('sends the call signal with the Gemini request', async () => {
        embedContent.mockResolvedValue({ embedding: { values: [0.1] } });

        await createProvider().embed('hola', 'RETRIEVAL_DOCUMENT', SERVING);

        const requestOptions = embedContent.mock.calls[0][1] as SingleRequestOptions;
        expect(requestOptions.signal).toBeInstanceOf(AbortSignal);
    });

    it('records ERROR, rethrows, and logs only the error name', async () => {
        embedContent.mockRejectedValue(new Error('boom'));

        await expect(createProvider().embed('hola', 'RETRIEVAL_DOCUMENT', SERVING)).rejects.toThrow('boom');

        expect(record).toHaveBeenCalledWith(expect.objectContaining({ status: 'ERROR' }));
        expect(logger.error).toHaveBeenCalledWith('Error embedding content (taskType=RETRIEVAL_DOCUMENT, error=Error)');
        expect(logger.error.mock.calls[0][0]).not.toContain('boom');
    });

    it('records REJECTED once the circuit is open', async () => {
        jest.useFakeTimers();
        embedContent.mockRejectedValue(new Error('boom'));
        const provider = createProvider();

        await Promise.allSettled(Array.from({ length: 5 }, async () => provider.embed('hola', 'RETRIEVAL_DOCUMENT', SERVING)));
        await expect(provider.embed('hola', 'RETRIEVAL_DOCUMENT', SERVING)).rejects.toMatchObject({ code: 'EOPENBREAKER' });

        expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'REJECTED' }));
    });

    it('keeps one circuit per model, so a failing model does not block the serving one', async () => {
        jest.useFakeTimers();
        embedContent.mockImplementation(async (request: { outputDimensionality?: number }) => {
            await Promise.resolve();
            if (request.outputDimensionality === OTHER.dimensions) {
                throw new Error('boom');
            }
            return { embedding: { values: [0.1] } };
        });
        const provider = createProvider();

        await Promise.allSettled(Array.from({ length: 5 }, async () => provider.embed('hola', 'RETRIEVAL_DOCUMENT', OTHER)));

        await expect(provider.embed('hola', 'RETRIEVAL_DOCUMENT', OTHER)).rejects.toMatchObject({ code: 'EOPENBREAKER' });
        await expect(provider.embed('hola', 'RETRIEVAL_DOCUMENT', SERVING)).resolves.toEqual([0.1]);
    });

    it('records TIMEOUT at the deadline and aborts the Gemini request', async () => {
        jest.useFakeTimers();
        embedContent.mockReturnValue(new Promise<never>(() => undefined));
        const provider = createProvider();

        const pending = provider.embed('hola', 'RETRIEVAL_QUERY', SERVING);
        const outcome = expect(pending).rejects.toBeInstanceOf(AiCallTimeoutError);
        await jest.advanceTimersByTimeAsync(EMBED_TIMEOUT_MS);
        await outcome;

        expect(record).toHaveBeenCalledWith(expect.objectContaining({ task: 'vocab-search-embedding', status: 'TIMEOUT' }));
        const requestOptions = embedContent.mock.calls[0][1] as SingleRequestOptions;
        expect(requestOptions.signal?.aborted).toBe(true);
    });
});
