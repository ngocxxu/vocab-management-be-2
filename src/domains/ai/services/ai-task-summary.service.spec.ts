import type { AiTaskResolver } from './ai-task-resolver.service';
import type { AiCallLogRepository, AiCallUsageRow } from '../repositories/ai-call-log.repository';
import type { LoggerService } from '@/shared';
import { AiTaskSummaryService } from './ai-task-summary.service';

const usageRow = (overrides: Partial<AiCallUsageRow>): AiCallUsageRow => ({
    task: 'chat',
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    calls: 1,
    ok: 1,
    timeout: 0,
    cancelled: 0,
    rejected: 0,
    error: 0,
    latencyP50Ms: 120,
    latencyP95Ms: 300,
    lastUsedAt: new Date('2026-12-22T10:00:00Z'),
    ...overrides,
});

describe('AiTaskSummaryService', () => {
    const resolver = { readOverride: jest.fn(), resolve: jest.fn(), readModelName: jest.fn() };
    const repository = { summarizeSince: jest.fn() };
    const logger = { warn: jest.fn() };
    let service: AiTaskSummaryService;

    beforeEach(() => {
        jest.resetAllMocks();
        resolver.readOverride.mockResolvedValue(null);
        resolver.resolve.mockResolvedValue({ provider: {}, providerType: 'groq', model: undefined, source: 'default' });
        resolver.readModelName.mockResolvedValue('llama-3.3-70b-versatile');
        service = new AiTaskSummaryService(resolver as unknown as AiTaskResolver, repository as unknown as AiCallLogRepository, logger as unknown as LoggerService);
    });

    it('lists embedding calls apart from the AI tasks', async () => {
        repository.summarizeSince.mockResolvedValue([
            usageRow({ task: 'chat' }),
            usageRow({ task: 'vocab-embedding', provider: 'gemini', model: 'gemini-embedding-001', calls: 3, ok: 2, timeout: 1 }),
        ]);

        const result = await service.summarize(7, new Date('2026-12-23T00:00:00Z'));

        expect(result.tasks.find((entry) => entry.task === 'chat')?.usage).toHaveLength(1);
        const taskNames: string[] = result.tasks.map((entry) => entry.task);
        expect(taskNames).not.toContain('vocab-embedding');
        expect(result.embeddings.find((entry) => entry.task === 'vocab-embedding')?.usage).toEqual([
            expect.objectContaining({ provider: 'gemini', calls: 3, ok: 2, timeout: 1, successRate: 2 / 3 }),
        ]);
    });

    it('lists both embedding tasks even when they made no calls', async () => {
        repository.summarizeSince.mockResolvedValue([]);

        const result = await service.summarize();

        expect(result.embeddings).toEqual([
            { task: 'vocab-embedding', usage: [] },
            { task: 'vocab-search-embedding', usage: [] },
        ]);
    });

    it('summarizes the window that ends at now', async () => {
        repository.summarizeSince.mockResolvedValue([]);

        const result = await service.summarize(7, new Date('2026-12-23T00:00:00Z'));

        expect(result.since).toBe('2026-12-16T00:00:00.000Z');
        expect(repository.summarizeSince).toHaveBeenCalledWith(new Date('2026-12-16T00:00:00Z'));
    });

    it('reports no effective provider and logs when a task cannot resolve', async () => {
        repository.summarizeSince.mockResolvedValue([]);
        resolver.resolve.mockRejectedValue(new Error('GROQ_API_KEY is not set'));

        const result = await service.summarize();

        expect(result.tasks.every((entry) => entry.effective === null)).toBe(true);
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Cannot resolve the provider of task chat'));
    });
});
