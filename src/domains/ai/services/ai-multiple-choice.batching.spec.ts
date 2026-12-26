import { AiMultipleChoiceService } from './ai-multiple-choice.service';

const CONCURRENCY_LIMIT = 3;
const BATCH_SIZE = 3;

// 27 vocab items = 9 batches of 3.
const vocabList = Array.from({ length: 27 }, (_, index) => ({
    textSource: `word-${index}`,
    sourceLanguageCode: 'vi',
    targetLanguageCode: 'en',
    textTargets: [{ textTarget: `chair-${index}` }],
})) as never;

const questionFor = (index: number) => ({
    correctAnswer: 'chair',
    type: 'textTarget',
    content: `question-${index}`,
    options: [
        { label: 'chair', value: 'chair' },
        { label: 'table', value: 'table' },
    ],
});

// Builds a valid JSON reply for however many items the batch prompt asks for.
function replyFor(prompt: string): string {
    const count = Number(/Generate (\d+) multiple choice/.exec(prompt)?.[1] ?? '0');
    return JSON.stringify({
        items: Array.from({ length: count }, (_, vocabIndex) => ({ vocabIndex, ...questionFor(vocabIndex) })),
    });
}

function buildService(generateContent: jest.Mock, redis: object) {
    const aiTaskRunner = {
        run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) =>
            invoke({ provider: { generateContent }, options: {}, model: 'test-model' }),
    };
    const languageNameService = { getLanguageName: jest.fn().mockResolvedValue('English') };
    const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };

    return new AiMultipleChoiceService(aiTaskRunner as never, languageNameService as never, logger as never, redis as never);
}

const emptyRedis = () => ({
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    client: { scan: jest.fn().mockResolvedValue(['0', []]), del: jest.fn().mockResolvedValue(0) },
});

describe('AiMultipleChoiceService batching', () => {
    it('returns one question per vocab item across all batches', async () => {
        // Arrange
        const generateContent = jest.fn(async (prompt: string) => Promise.resolve(replyFor(prompt)));
        const service = buildService(generateContent, emptyRedis());

        // Act
        const questions = await service.generateMultipleChoiceQuestions(vocabList);

        // Assert
        expect(generateContent).toHaveBeenCalledTimes(27 / BATCH_SIZE);
        expect(questions).toHaveLength(27);
    });

    it('never runs more batches at once than the concurrency limit', async () => {
        // Arrange
        let inFlight = 0;
        let maxInFlight = 0;
        const generateContent = jest.fn(async (prompt: string) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 10));
            inFlight -= 1;
            return replyFor(prompt);
        });
        const service = buildService(generateContent, emptyRedis());

        // Act
        await service.generateMultipleChoiceQuestions(vocabList);

        // Assert
        expect(maxInFlight).toBe(CONCURRENCY_LIMIT);
    });

    it('stops starting new batches after one batch fails and rethrows that error', async () => {
        // Arrange
        const generateContent = jest.fn(async () => Promise.reject(new Error('provider exploded')));
        const service = buildService(generateContent, emptyRedis());

        // Act & Assert
        await expect(service.generateMultipleChoiceQuestions(vocabList)).rejects.toThrow('provider exploded');
        expect(generateContent.mock.calls.length).toBeLessThan(27 / BATCH_SIZE);
    });

    it('reuses a cached batch and calls the AI only for the missing batches', async () => {
        // Arrange
        const cachedBatch = [questionFor(0), questionFor(1), questionFor(2)];
        const redis = emptyRedis();
        redis.get.mockImplementation(async (_prefix: string, key: string) => Promise.resolve(key.endsWith(':multiple-choice:batch:0') ? JSON.stringify(cachedBatch) : null));
        const generateContent = jest.fn(async (prompt: string) => Promise.resolve(replyFor(prompt)));
        const service = buildService(generateContent, redis);

        // Act
        const questions = await service.generateMultipleChoiceQuestions(vocabList, undefined, { jobKey: 'trainer-1' });

        // Assert
        expect(generateContent).toHaveBeenCalledTimes(8);
        expect(questions).toHaveLength(27);
        expect(redis.set).toHaveBeenCalledTimes(8);
    });

    it('clears the trainer batch cache after a successful run', async () => {
        // Arrange
        const redis = emptyRedis();
        const generateContent = jest.fn(async (prompt: string) => Promise.resolve(replyFor(prompt)));
        const service = buildService(generateContent, redis);

        // Act
        await service.generateMultipleChoiceQuestions(vocabList, undefined, { jobKey: 'trainer-1' });

        // Assert
        expect(redis.client.scan).toHaveBeenCalledWith('0', 'MATCH', expect.stringContaining('trainer-1:multiple-choice:*'), 'COUNT', expect.any(Number));
    });

    it('keeps finished batches when the run fails', async () => {
        // Arrange
        const redis = emptyRedis();
        const generateContent = jest.fn(async () => Promise.reject(new Error('provider exploded')));
        const service = buildService(generateContent, redis);

        // Act & Assert
        await expect(service.generateMultipleChoiceQuestions(vocabList, undefined, { jobKey: 'trainer-1' })).rejects.toThrow('provider exploded');
        expect(redis.client.scan).not.toHaveBeenCalled();
    });

    it('calls onBatchDone once for every finished batch', async () => {
        // Arrange
        const generateContent = jest.fn(async (prompt: string) => Promise.resolve(replyFor(prompt)));
        const onBatchDone = jest.fn().mockResolvedValue(undefined);
        const service = buildService(generateContent, emptyRedis());

        // Act
        await service.generateMultipleChoiceQuestions(vocabList, undefined, { onBatchDone });

        // Assert
        expect(onBatchDone).toHaveBeenCalledTimes(27 / BATCH_SIZE);
    });
});
