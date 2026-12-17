import { captureSentryException } from '@/shared/utils/sentry.util';
import { ReminderScheduleStatus } from '@prisma/client';
import { REMINDER_CONFIG } from '../config/reminder.config';
import { VOCAB_TRAINER_ENTITY } from '../strategies/vocab-trainer-acted-check.strategy';
import { EEmailTemplate } from '../utils';
import { ReminderReconciliationService } from './reminder-reconciliation.service';

jest.mock('@/shared/utils/sentry.util', () => ({ captureSentryException: jest.fn() }));

interface FakeJob {
    getState: jest.Mock;
}

function fakeJob(state: string): FakeJob {
    return { getState: jest.fn().mockResolvedValue(state) };
}

type StalledFsrsRow = { id: string; template: string; updatedAt: Date };
type FsrsCursor = { updatedAt: Date; id: string };

// Serves pages like the real query: rows after the cursor, oldest first, at most `take`.
function pageStalledFsrs(rows: StalledFsrsRow[], take: number, after?: FsrsCursor): StalledFsrsRow[] {
    const isAfter = (row: StalledFsrsRow): boolean =>
        !after || row.updatedAt.getTime() > after.updatedAt.getTime() || (row.updatedAt.getTime() === after.updatedAt.getTime() && row.id > after.id);
    return rows
        .filter(isAfter)
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || (a.id < b.id ? -1 : 1))
        .slice(0, take);
}

function createReconciliation(
    options: {
        queued?: Array<{ id: string; attempt: number }>;
        job?: FakeJob;
        stalledFsrs?: StalledFsrsRow[];
        stalledClassic?: Array<{ id: string; attempt: number }>;
    } = {},
) {
    const producer = { getReminderScheduleJob: jest.fn().mockResolvedValue(options.job) };
    const repository = {
        releaseStaleClaims: jest.fn().mockResolvedValue(0),
        findQueuedOlderThan: jest.fn().mockResolvedValue(options.queued ?? []),
        recordFailedAttempt: jest.fn().mockResolvedValue(true),
        findStalledFsrsSending: jest.fn((_olderThan: Date, take: number, after?: FsrsCursor) => pageStalledFsrs(options.stalledFsrs ?? [], take, after)),
        findStalledClassicSending: jest.fn().mockResolvedValue(options.stalledClassic ?? []),
        collapseOverdueEscalations: jest.fn().mockResolvedValue(0),
        findInitialSentRemindersBefore: jest.fn().mockResolvedValue([]),
        inTransaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work({})),
        createEscalationsForInitial: jest.fn().mockResolvedValue(undefined),
    };
    const vocabTrainerRepository = { findLastExamSubmittedAt: jest.fn() };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const service = new ReminderReconciliationService(producer as never, repository as never, vocabTrainerRepository as never, logger as never);

    return { service, producer, repository, vocabTrainerRepository };
}

// The repo's .env sets REMINDER_RECONCILIATION_ENABLED=false, and jest loads .env, so tick() would do nothing. Enable it for these tests.
let savedReconciliationFlag: string | undefined;

beforeEach(() => {
    savedReconciliationFlag = process.env.REMINDER_RECONCILIATION_ENABLED;
    process.env.REMINDER_RECONCILIATION_ENABLED = 'true';
});

afterEach(() => {
    if (savedReconciliationFlag === undefined) {
        delete process.env.REMINDER_RECONCILIATION_ENABLED;
    } else {
        process.env.REMINDER_RECONCILIATION_ENABLED = savedReconciliationFlag;
    }
});

type SentInitial = { id: string; sentAt: Date; entityType: string; entityId: string };
type SentCursor = { sentAt: Date; id: string };

// Serves pages like the real query: rows after the cursor, oldest first, at most `take`.
function pageSentInitials(rows: SentInitial[], take: number, after?: SentCursor): SentInitial[] {
    const isAfter = (row: SentInitial): boolean =>
        !after || row.sentAt.getTime() > after.sentAt.getTime() || (row.sentAt.getTime() === after.sentAt.getTime() && row.id > after.id);
    return rows
        .filter(isAfter)
        .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime() || (a.id < b.id ? -1 : 1))
        .slice(0, take);
}

function sentInitial(index: number, entityId: string): SentInitial {
    return {
        id: `init-${String(index).padStart(3, '0')}`,
        sentAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
        entityType: VOCAB_TRAINER_ENTITY,
        entityId,
    };
}

describe('ReminderReconciliationService: missing escalations', () => {
    // The trainer acted on June 1, after every row was sent in January, so those rows are answered.
    const ACTED_AT = new Date('2026-06-01T00:00:00.000Z');

    function setupMissingEscalations(rows: SentInitial[], answeredEntityIds: Set<string>) {
        const { service, repository, vocabTrainerRepository } = createReconciliation();
        repository.findInitialSentRemindersBefore.mockImplementation(async (_threshold: Date, take: number, after?: SentCursor) => {
            const page = await Promise.resolve(pageSentInitials(rows, take, after));
            return page;
        });
        vocabTrainerRepository.findLastExamSubmittedAt.mockImplementation(async (entityId: string) => {
            const lastExamSubmittedAt = answeredEntityIds.has(entityId) ? ACTED_AT : null;
            const result = await Promise.resolve({ lastExamSubmittedAt });
            return result;
        });
        return { service, repository };
    }

    it('reaches rows behind a full page cap of answered rows on the next tick', async () => {
        // Arrange: 200 answered rows fill one tick's page cap, then 5 rows still need escalations.
        const rows = Array.from({ length: 205 }, (_, i) => sentInitial(i, `vt-${i}`));
        const answered = new Set(rows.slice(0, 200).map((row) => row.entityId));
        const { service, repository } = setupMissingEscalations(rows, answered);

        // Act
        await service.tick();
        await service.tick();

        // Assert
        expect(repository.createEscalationsForInitial).toHaveBeenCalledTimes(5);
    });

    it('creates no escalation for a row whose trainer answered, and does for one that did not', async () => {
        // Arrange
        const rows = [sentInitial(0, 'vt-answered'), sentInitial(1, 'vt-open')];
        const { service, repository } = setupMissingEscalations(rows, new Set(['vt-answered']));

        // Act
        await service.tick();

        // Assert
        expect(repository.createEscalationsForInitial).toHaveBeenCalledTimes(1);
        expect(repository.createEscalationsForInitial.mock.calls[0]?.[1]).toMatchObject({ id: 'init-001' });
    });

    it('starts the next scan from the oldest row after a scan that reached the end', async () => {
        // Arrange
        const rows = [sentInitial(0, 'vt-0'), sentInitial(1, 'vt-1')];
        const { service, repository } = setupMissingEscalations(rows, new Set());

        // Act
        await service.tick();
        await service.tick();

        // Assert: the first page of the second tick has no cursor
        const calls = repository.findInitialSentRemindersBefore.mock.calls;
        expect(calls[calls.length - 1]?.[2]).toBeUndefined();
    });
});

describe('ReminderReconciliationService: QUEUED rows without a live job', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('retries a QUEUED row that has no job, with one more attempt', async () => {
        // Arrange
        const { service, repository } = createReconciliation({ queued: [{ id: 's1', attempt: 0 }] });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).toHaveBeenCalledWith(
            's1',
            ReminderScheduleStatus.QUEUED,
            expect.objectContaining({ terminal: false, nextAttempt: 1 }),
            'orphaned_queue',
            expect.any(String),
        );
    });

    it('only looks at rows QUEUED for longer than the orphan age, oldest first', async () => {
        // Arrange
        const { service, repository } = createReconciliation();
        const before = Date.now();

        // Act
        await service.tick();

        // Assert
        const [olderThan, take] = repository.findQueuedOlderThan.mock.calls[0] as [Date, number];
        expect(olderThan.getTime()).toBeGreaterThanOrEqual(before - REMINDER_CONFIG.reconciliation.orphanedQueuedAfterMs);
        expect(olderThan.getTime()).toBeLessThanOrEqual(Date.now() - REMINDER_CONFIG.reconciliation.orphanedQueuedAfterMs);
        expect(take).toBe(50);
    });

    it.each(['waiting', 'delayed', 'active', 'paused', 'stuck'])('leaves a QUEUED row alone while its job is %s', async (state) => {
        // Arrange
        const { service, repository } = createReconciliation({ queued: [{ id: 's1', attempt: 0 }], job: fakeJob(state) });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).not.toHaveBeenCalled();
    });

    it.each(['failed', 'completed'])('treats a %s job as no live job and retries the row', async (state) => {
        // Arrange
        const { service, repository } = createReconciliation({ queued: [{ id: 's1', attempt: 0 }], job: fakeJob(state) });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).toHaveBeenCalledTimes(1);
    });

    it('makes the retry terminal when it reaches the maximum attempts', async () => {
        // Arrange
        const { service, repository } = createReconciliation({ queued: [{ id: 's1', attempt: REMINDER_CONFIG.retry.maxAttempts - 1 }] });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).toHaveBeenCalledWith(
            's1',
            ReminderScheduleStatus.QUEUED,
            expect.objectContaining({ terminal: true, nextAttempt: REMINDER_CONFIG.retry.maxAttempts }),
            'orphaned_queue',
            expect.any(String),
        );
    });
});

describe('ReminderReconciliationService: stuck FSRS rows in SENDING', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('reports a stuck FSRS row to Sentry and changes nothing', async () => {
        // Arrange
        const { service, repository } = createReconciliation({
            stalledFsrs: [{ id: 'f1', template: EEmailTemplate.FSRS_DUE_REMINDER, updatedAt: new Date('2026-11-16T09:00:00.000Z') }],
        });

        // Act
        await service.tick();

        // Assert
        expect(captureSentryException).toHaveBeenCalledTimes(1);
        expect(repository.recordFailedAttempt).not.toHaveBeenCalled();
    });

    it('reports the same stuck row only once while it stays stuck', async () => {
        // Arrange
        const { service } = createReconciliation({
            stalledFsrs: [{ id: 'f1', template: EEmailTemplate.FSRS_DUE_REMINDER, updatedAt: new Date('2026-11-16T09:00:00.000Z') }],
        });

        // Act
        await service.tick();
        await service.tick();

        // Assert
        expect(captureSentryException).toHaveBeenCalledTimes(1);
    });

    it('reports every stuck FSRS row when the backlog is larger than one page, and never twice', async () => {
        // Arrange
        const rows = Array.from({ length: 120 }, (_, index) => ({
            id: `f${index}`,
            template: EEmailTemplate.FSRS_DUE_REMINDER,
            updatedAt: new Date(Date.UTC(2026, 10, 16, 9, 0, index)),
        }));
        const { service, repository } = createReconciliation({ stalledFsrs: rows });

        // Act
        await service.tick();
        await service.tick();

        // Assert: 50 + 50 + 20 reads per tick, and the second tick reports nothing new.
        expect(captureSentryException).toHaveBeenCalledTimes(120);
        expect(repository.findStalledFsrsSending).toHaveBeenCalledTimes(6);
    });
});

describe('ReminderReconciliationService: stuck classic rows in SENDING', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('retries a classic row stuck in SENDING with no live job, with one more attempt', async () => {
        // Arrange
        const { service, repository } = createReconciliation({ stalledClassic: [{ id: 'c1', attempt: 0 }] });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).toHaveBeenCalledWith(
            'c1',
            ReminderScheduleStatus.SENDING,
            expect.objectContaining({ terminal: false, nextAttempt: 1 }),
            'stuck_sending',
            expect.any(String),
        );
    });

    it('only looks at classic rows in SENDING for longer than the stall age', async () => {
        // Arrange
        const { service, repository } = createReconciliation();
        const before = Date.now();

        // Act
        await service.tick();

        // Assert
        const [olderThan, take] = repository.findStalledClassicSending.mock.calls[0] as [Date, number];
        expect(olderThan.getTime()).toBeGreaterThanOrEqual(before - REMINDER_CONFIG.reconciliation.stalledSendingAfterMs);
        expect(olderThan.getTime()).toBeLessThanOrEqual(Date.now() - REMINDER_CONFIG.reconciliation.stalledSendingAfterMs);
        expect(take).toBe(50);
    });

    it.each(['waiting', 'delayed', 'active', 'paused', 'stuck'])('leaves a classic SENDING row alone while its job is %s', async (state) => {
        // Arrange
        const { service, repository } = createReconciliation({ stalledClassic: [{ id: 'c1', attempt: 0 }], job: fakeJob(state) });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).not.toHaveBeenCalled();
    });

    it.each(['failed', 'completed'])('retries a classic SENDING row whose job is %s', async (state) => {
        // Arrange
        const { service, repository } = createReconciliation({ stalledClassic: [{ id: 'c1', attempt: 0 }], job: fakeJob(state) });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).toHaveBeenCalledTimes(1);
    });

    it('makes the retry terminal when it reaches the maximum attempts', async () => {
        // Arrange
        const { service, repository } = createReconciliation({ stalledClassic: [{ id: 'c1', attempt: REMINDER_CONFIG.retry.maxAttempts - 1 }] });

        // Act
        await service.tick();

        // Assert
        expect(repository.recordFailedAttempt).toHaveBeenCalledWith(
            'c1',
            ReminderScheduleStatus.SENDING,
            expect.objectContaining({ terminal: true, nextAttempt: REMINDER_CONFIG.retry.maxAttempts }),
            'stuck_sending',
            expect.any(String),
        );
    });
});
