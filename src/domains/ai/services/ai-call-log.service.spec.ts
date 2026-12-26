import type { AiCallLogInput } from '../repositories/ai-call-log.repository';
import { captureSentryException } from '@/shared/utils/sentry.util';
import { AiCallLogService } from './ai-call-log.service';

jest.mock('@/shared/utils/sentry.util', () => ({ captureSentryException: jest.fn() }));

const entry: AiCallLogInput = { task: 'chat', provider: 'groq', model: 'llama-test', status: 'OK', latencyMs: 120 };

function buildService(createImpl: jest.Mock = jest.fn().mockResolvedValue(undefined)) {
    const repository = { create: createImpl, deleteCreatedBefore: jest.fn().mockResolvedValue(3), upsertDailyRollup: jest.fn().mockResolvedValue(2) };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const service = new AiCallLogService(repository as never, logger as never);

    return { service, repository, logger };
}

/** Lets the fire-and-forget write settle before the test asserts on it. */
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
};

beforeEach(() => {
    jest.clearAllMocks();
});

describe('AiCallLogService.record', () => {
    it('writes the entry through the repository', async () => {
        // Arrange
        const { service, repository } = buildService();

        // Act
        service.record(entry);
        await settle();

        // Assert
        expect(repository.create).toHaveBeenCalledWith(entry);
    });

    it('logs and reports a failed write, and never throws into the AI call', async () => {
        // Arrange
        const { service, logger } = buildService(jest.fn().mockRejectedValue(new Error('db down')));

        // Act & Assert
        expect(() => service.record(entry)).not.toThrow();
        await settle();
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('db down'));
        expect(captureSentryException).toHaveBeenCalledTimes(1);
    });
});

describe('AiCallLogService.purgeExpired', () => {
    it('deletes rows created more than 30 days before now', async () => {
        // Arrange
        const { service, repository } = buildService();

        // Act
        const deleted = await service.purgeExpired(new Date('2026-12-23T00:00:00.000Z'));

        // Assert
        expect(repository.deleteCreatedBefore).toHaveBeenCalledWith(new Date('2026-11-23T00:00:00.000Z'));
        expect(deleted).toBe(3);
    });
});

describe('AiCallLogService.purgeOnSchedule', () => {
    it('logs how many rows the scheduled purge deleted', async () => {
        // Arrange
        const { service, logger } = buildService();

        // Act
        await service.purgeOnSchedule();

        // Assert
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('deleted 3 rows older than 30 days'));
    });

    it('does not throw when the purge fails, and logs it', async () => {
        // Arrange
        const { service, repository, logger } = buildService();
        repository.deleteCreatedBefore.mockRejectedValue(new Error('db down'));

        // Act & Assert
        await expect(service.purgeOnSchedule()).resolves.toBeUndefined();
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('db down'));
    });
});

describe('AiCallLogService.rollupRecentDays', () => {
    it('rolls up each complete UTC day of the lookback window, yesterday first', async () => {
        // Arrange
        const { service, repository } = buildService();

        // Act
        const written = await service.rollupRecentDays(new Date('2026-12-24T10:00:00.000Z'));

        // Assert
        expect(repository.upsertDailyRollup).toHaveBeenCalledTimes(7);
        expect(repository.upsertDailyRollup.mock.calls[0]).toEqual(['2026-12-23']);
        expect(repository.upsertDailyRollup.mock.calls[6]).toEqual(['2026-12-17']);
        expect(written).toBe(14);
    });

    it('never rolls up the current day, which is still open', async () => {
        // Arrange
        const { service, repository } = buildService();

        // Act
        await service.rollupRecentDays(new Date('2026-12-24T23:59:59.000Z'));

        // Assert
        expect(repository.upsertDailyRollup).not.toHaveBeenCalledWith('2026-12-24');
    });
});

describe('AiCallLogService.rollupOnSchedule', () => {
    it('logs how many daily rows the scheduled rollup wrote', async () => {
        // Arrange
        const { service, logger } = buildService();

        // Act
        await service.rollupOnSchedule();

        // Assert
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('wrote 14 daily rows'));
    });

    it('does not throw when the rollup fails, and logs it', async () => {
        // Arrange
        const { service, repository, logger } = buildService();
        repository.upsertDailyRollup.mockRejectedValue(new Error('db down'));

        // Act & Assert
        await expect(service.rollupOnSchedule()).resolves.toBeUndefined();
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('db down'));
    });
});
