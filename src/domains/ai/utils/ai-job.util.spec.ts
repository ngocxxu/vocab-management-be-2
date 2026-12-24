import { AiCallTimeoutError, classifyAiJobFailure, remainingJobBudgetMs, StaleAiJobError, withAiCallTimeout } from './ai-job.util';

describe('ai-job.util', () => {
    describe('withAiCallTimeout', () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        test('returns the value when the call settles in time', async () => {
            // Act
            const result = await withAiCallTimeout(jest.fn().mockResolvedValue('ok'), 'call', 50);

            // Assert
            expect(result).toBe('ok');
        });

        test('rejects with AiCallTimeoutError when the call never settles', async () => {
            // Arrange
            jest.useFakeTimers();
            const hung = new Promise<string>(() => undefined);

            // Act
            const pending = withAiCallTimeout(jest.fn().mockReturnValue(hung), 'Gemini call', 1000);
            const assertion = expect(pending).rejects.toBeInstanceOf(AiCallTimeoutError);
            await jest.advanceTimersByTimeAsync(1000);

            // Assert
            await assertion;
        });

        test('propagates the original error when the call fails first', async () => {
            // Act + Assert
            await expect(withAiCallTimeout(jest.fn().mockRejectedValue(new Error('boom')), 'call', 50)).rejects.toThrow('boom');
        });

        test('aborts the signal it gives the call when the deadline passes, so the HTTP request is cancelled', async () => {
            // Arrange
            jest.useFakeTimers();
            const hung = new Promise<string>(() => undefined);
            const run = jest.fn().mockReturnValue(hung);

            // Act
            const pending = withAiCallTimeout(run, 'Gemini call', 1000);
            const assertion = expect(pending).rejects.toBeInstanceOf(AiCallTimeoutError);
            await jest.advanceTimersByTimeAsync(1000);

            // Assert
            await assertion;
            const { signal } = run.mock.calls[0][0] as { signal: AbortSignal };
            expect(signal.aborted).toBe(true);
            expect(signal.reason).toBeInstanceOf(AiCallTimeoutError);
        });
    });

    describe('remainingJobBudgetMs', () => {
        test('is the job budget minus the time already spent', () => {
            expect(remainingJobBudgetMs(1000, 140_000, 31_000)).toBe(110_000);
        });

        test('never goes below zero', () => {
            expect(remainingJobBudgetMs(0, 1000, 5000)).toBe(0);
        });
    });

    describe('classifyAiJobFailure', () => {
        const job = (attemptsMade: number, attempts = 3): Parameters<typeof classifyAiJobFailure>[0] => ({ attemptsMade, opts: { attempts } }) as never;

        test('is neither permanent nor final on an early attempt', () => {
            expect(classifyAiJobFailure(job(0), new Error('flaky'))).toEqual({ permanent: false, finalAttempt: false });
        });

        test('is final, not permanent, on the last attempt', () => {
            expect(classifyAiJobFailure(job(2), new Error('flaky'))).toEqual({ permanent: false, finalAttempt: true });
        });

        test('treats a rate limit as permanent and final even on the first attempt', () => {
            expect(classifyAiJobFailure(job(0), new Error('[429 Too Many Requests] slow down'))).toEqual({ permanent: true, finalAttempt: true });
        });

        test('treats a stale job as permanent and final', () => {
            expect(classifyAiJobFailure(job(0), new StaleAiJobError('j1', 'u1'))).toEqual({ permanent: true, finalAttempt: true });
        });

        test('defaults to a single attempt when the job has no attempts option', () => {
            expect(classifyAiJobFailure({ attemptsMade: 0, opts: {} } as never, new Error('x'))).toEqual({ permanent: false, finalAttempt: true });
        });
    });
});
