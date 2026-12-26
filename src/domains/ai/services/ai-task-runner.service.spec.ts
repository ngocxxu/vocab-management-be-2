import { AI_TASK } from '../constants/ai-task.constant';
import { AiCallTimeoutError } from '../utils/ai-job.util';
import { AiTaskRunner } from './ai-task-runner.service';

const provider = { generateContent: jest.fn() };

// The resolver and the call log are stubbed. The runner's own rules are what these tests check.
function buildRunner(overrides: { resolved?: Record<string, unknown>; resolveError?: Error; modelName?: string } = {}) {
    const resolved = { provider, providerType: 'groq', model: undefined, source: 'default', ...overrides.resolved };
    const resolver = {
        resolve: overrides.resolveError ? jest.fn().mockRejectedValue(overrides.resolveError) : jest.fn().mockResolvedValue(resolved),
        readModelName: jest.fn().mockResolvedValue(overrides.modelName ?? 'llama-test'),
    };
    const callLog = { record: jest.fn() };
    const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
    // The call gate is not under test here: it runs the call at once.
    const gate = { run: async (_timeoutMs: number, _signal: AbortSignal | undefined, invoke: () => Promise<unknown>) => invoke() };
    const runner = new AiTaskRunner(resolver as never, callLog as never, logger as never, gate as never);

    return { runner, resolver, callLog, logger };
}

describe('AiTaskRunner.run', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('returns the reply and records one OK call', async () => {
        // Arrange
        const { runner, callLog } = buildRunner();

        // Act
        const result = await runner.run(AI_TASK.CHAT, 'u1', {}, jest.fn().mockResolvedValue('reply'));

        // Assert
        expect(result).toBe('reply');
        expect(callLog.record).toHaveBeenCalledWith({
            task: AI_TASK.CHAT,
            provider: 'groq',
            model: 'llama-test',
            status: 'OK',
            latencyMs: expect.any(Number),
        });
    });

    it('gives the call the caller signal, its deadline, and the task model override', async () => {
        // Arrange
        const controller = new AbortController();
        const { runner, resolver } = buildRunner({ resolved: { model: 'override-model' }, modelName: 'override-model' });
        const invoke = jest.fn().mockResolvedValue('ok');

        // Act
        await runner.run(AI_TASK.TRANSLATION_EVALUATION, 'u1', { signal: controller.signal, timeoutMs: 120_000 }, invoke);

        // Assert
        expect(resolver.resolve).toHaveBeenCalledWith(AI_TASK.TRANSLATION_EVALUATION, 'u1');
        const target = invoke.mock.calls[0][0];
        expect(target.options.signal).toBe(controller.signal);
        expect(target.options.timeoutMs).toBe(120_000);
        expect(target.options.model).toBe('override-model');
        expect(target.model).toBe('override-model');
    });

    it('records ERROR, rethrows the provider error unchanged, and logs no error text', async () => {
        // Arrange
        const { runner, callLog, logger } = buildRunner();
        const providerError = new Error('secret student answer');

        // Act & Assert
        await expect(runner.run(AI_TASK.CHAT, 'u1', {}, async () => Promise.reject(providerError))).rejects.toBe(providerError);
        expect(callLog.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'ERROR' }));
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(String(logger.warn.mock.calls[0][0])).not.toContain('secret student answer');
    });

    it('never records OK for a reply that arrives after the deadline: TIMEOUT, and the abort reason is thrown', async () => {
        // Arrange
        const controller = new AbortController();
        const timeoutError = new AiCallTimeoutError('Translation evaluation', 120_000);
        const { runner, callLog } = buildRunner();

        // Act
        const pending = runner.run(AI_TASK.TRANSLATION_EVALUATION, 'u1', { signal: controller.signal }, async () => {
            controller.abort(timeoutError);
            await Promise.resolve();
            return 'late reply';
        });

        // Assert
        await expect(pending).rejects.toBe(timeoutError);
        expect(callLog.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'TIMEOUT' }));
    });

    it('records CANCELLED when the caller cancels during the call', async () => {
        // Arrange
        const cancelReason = new Error('user left');
        const controller = new AbortController();
        const { runner, callLog } = buildRunner();

        // Act
        const pending = runner.run(AI_TASK.CHAT, 'u1', { signal: controller.signal }, async () => {
            controller.abort(cancelReason);
            await Promise.resolve();
            return 'late reply';
        });

        // Assert
        await expect(pending).rejects.toBe(cancelReason);
        expect(callLog.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'CANCELLED' }));
    });

    it('never sends a call whose signal is already aborted', async () => {
        // Arrange
        const controller = new AbortController();
        controller.abort(new AiCallTimeoutError('Chat', 1000));
        const { runner, callLog } = buildRunner();
        const invoke = jest.fn();

        // Act & Assert
        await expect(runner.run(AI_TASK.CHAT, 'u1', { signal: controller.signal }, invoke)).rejects.toBeInstanceOf(AiCallTimeoutError);
        expect(invoke).not.toHaveBeenCalled();
        expect(callLog.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'TIMEOUT' }));
    });

    it('records ERROR with unknown provider and model when the target cannot be resolved', async () => {
        // Arrange
        const { runner, callLog } = buildRunner({ resolveError: new Error('no api key') });
        const invoke = jest.fn();

        // Act & Assert
        await expect(runner.run(AI_TASK.CHAT, 'u1', {}, invoke)).rejects.toThrow('no api key');
        expect(invoke).not.toHaveBeenCalled();
        expect(callLog.record).toHaveBeenCalledWith({
            task: AI_TASK.CHAT,
            provider: 'unknown',
            model: 'unknown',
            status: 'ERROR',
            latencyMs: expect.any(Number),
        });
    });

    it('maps an open circuit breaker to REJECTED', async () => {
        // Arrange
        const { runner, callLog } = buildRunner();
        const breakerError = Object.assign(new Error('Breaker is open'), { code: 'EOPENBREAKER' });

        // Act & Assert
        await expect(runner.run(AI_TASK.CHAT, 'u1', {}, async () => Promise.reject(breakerError))).rejects.toBe(breakerError);
        expect(callLog.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'REJECTED' }));
    });
});
