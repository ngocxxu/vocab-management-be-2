import { runAiBatches, wordSetFingerprint } from './ai-batch.util';
import { AiJobCancelledError } from './ai-job.util';

describe('wordSetFingerprint', () => {
    const vocab = (id: string, textSource: string, targets: string[]) => ({ id, textSource, textTargets: targets.map((textTarget) => ({ textTarget })) });

    test('is the same for the same words in another order', () => {
        // Arrange
        const first = [vocab('v1', 'hello', ['xin chào']), vocab('v2', 'cat', ['mèo'])];
        const second = [vocab('v2', 'cat', ['mèo']), vocab('v1', 'hello', ['xin chào'])];

        // Act + Assert
        expect(wordSetFingerprint(first)).toBe(wordSetFingerprint(second));
    });

    test.each([
        ['a word is changed', [vocab('v1', 'hi', ['xin chào']), vocab('v2', 'cat', ['mèo'])]],
        ['a translation is changed', [vocab('v1', 'hello', ['chào']), vocab('v2', 'cat', ['mèo'])]],
        ['a word is removed', [vocab('v1', 'hello', ['xin chào'])]],
    ])('changes when %s', (_label, changed) => {
        // Arrange
        const original = [vocab('v1', 'hello', ['xin chào']), vocab('v2', 'cat', ['mèo'])];

        // Act + Assert
        expect(wordSetFingerprint(changed)).not.toBe(wordSetFingerprint(original));
    });
});

/** Fake Redis: `get` returns a stored batch (or null), `set` stores it, `client` is only used by deleteBatchCache. */
function fakeRedis(cached: Record<string, string> = {}) {
    return {
        get: jest.fn(async (_prefix: string, key: string) => Promise.resolve(cached[key] ?? null)),
        set: jest.fn(async () => Promise.resolve('OK')),
        client: { scan: jest.fn(async () => Promise.resolve(['0', []])), del: jest.fn(async () => Promise.resolve(0)) },
    };
}

const logger = { warn: jest.fn() };

describe('runAiBatches', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('reports progress after each batch and returns the results in batch order', async () => {
        // Arrange
        const redis = fakeRedis();
        const progress: Array<{ done: number; total: number }> = [];
        const invoke = jest.fn(async (batchNumber: number) => Promise.resolve((batchNumber + 1) * 10));

        // Act
        const results = await runAiBatches({
            scope: 'multiple-choice',
            batchCount: 3,
            options: { jobKey: 'trainer-1:job-1', onBatchDone: async (p) => Promise.resolve(void progress.push(p)) },
            logger: logger as never,
            redis: redis as never,
            invoke,
        });

        // Assert
        expect(results).toEqual([10, 20, 30]);
        expect(progress).toEqual([
            { done: 1, total: 3 },
            { done: 2, total: 3 },
            { done: 3, total: 3 },
        ]);
    });

    test('a job cancelled before its batches run makes no AI call', async () => {
        // Arrange
        const redis = fakeRedis();
        const invoke = jest.fn(async () => Promise.resolve('never'));

        // Act & Assert
        await expect(
            runAiBatches({
                scope: 'multiple-choice',
                batchCount: 2,
                options: { jobKey: 'trainer-1:job-2', isCancelled: async () => Promise.resolve(true) },
                logger: logger as never,
                redis: redis as never,
                invoke,
            }),
        ).rejects.toBeInstanceOf(AiJobCancelledError);
        expect(invoke).not.toHaveBeenCalled();
    });

    test('a batch already in the cache is reused: no AI call, progress still reported', async () => {
        // Arrange
        const cacheKey = 'trainer-1:job-3:multiple-choice:batch:0';
        const redis = fakeRedis({ [cacheKey]: JSON.stringify('cached') });
        const progress: Array<{ done: number; total: number }> = [];
        const invoke = jest.fn(async () => Promise.resolve('fresh'));

        // Act
        const results = await runAiBatches({
            scope: 'multiple-choice',
            batchCount: 1,
            options: { jobKey: 'trainer-1:job-3', onBatchDone: async (p) => Promise.resolve(void progress.push(p)) },
            logger: logger as never,
            redis: redis as never,
            invoke,
        });

        // Assert
        expect(results).toEqual(['cached']);
        expect(invoke).not.toHaveBeenCalled();
        expect(progress).toEqual([{ done: 1, total: 1 }]);
    });
});
