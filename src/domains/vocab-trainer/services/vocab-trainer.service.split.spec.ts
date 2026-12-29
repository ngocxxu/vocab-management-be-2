import type { VocabTrainerInput } from '../dto';
import type { VocabTrainerRepository } from '../repositories';
import { QuestionType, TrainerMode, TrainerStatus, VocabTrainer } from '@prisma/client';
import { VocabTrainerService } from './vocab-trainer.service';

function trainerRow(overrides: Partial<VocabTrainer> = {}): VocabTrainer {
    return {
        id: 't1',
        name: 'Week 1',
        status: TrainerStatus.PENDING,
        questionType: QuestionType.MULTIPLE_CHOICE,
        mode: TrainerMode.CLASSIC,
        userId: 'u1',
        countTime: 0,
        setCountTime: 0,
        reminderTime: 0,
        reminderDisabled: false,
        reminderRepeat: 0,
        reminderLastRemind: new Date('2026-11-01T00:00:00.000Z'),
        vocabAssignments: [],
        results: [],
        attempt: null,
        ...overrides,
    } as unknown as VocabTrainer;
}

function createFakes() {
    const repo = {
        countOwnedVocabs: jest.fn(),
        create: jest.fn(),
        findById: jest.fn(),
        inTransaction: jest.fn().mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({})),
    };
    const service = new VocabTrainerService(
        repo as unknown as VocabTrainerRepository,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
    );

    return { service, repo };
}

const vocabIds = (count: number): string[] => Array.from({ length: count }, (_, index) => `v${index}`);

const classicInput = (overrides: Partial<VocabTrainerInput> = {}): VocabTrainerInput =>
    ({ name: 'Week 1', mode: TrainerMode.CLASSIC, questionType: QuestionType.MULTIPLE_CHOICE, ...overrides }) as VocabTrainerInput;

describe('VocabTrainerService.create: word limit', () => {
    it('writes one trainer for a pick at the limit', async () => {
        // Arrange
        const { service, repo } = createFakes();
        repo.countOwnedVocabs.mockResolvedValue(30);
        repo.create.mockResolvedValueOnce(trainerRow({ id: 't1' }));
        repo.findById.mockResolvedValueOnce(trainerRow({ id: 't1' }));

        // Act
        const result = await service.create(classicInput({ vocabAssignmentIds: vocabIds(30) }), 'u1');

        // Assert
        expect(repo.create).toHaveBeenCalledTimes(1);
        expect(result.splitTrainerIds).toBeUndefined();
    });

    it('splits 31 words into two named trainers of 16 and 15, in one transaction', async () => {
        // Arrange
        const { service, repo } = createFakes();
        repo.countOwnedVocabs.mockResolvedValue(31);
        repo.create.mockResolvedValueOnce(trainerRow({ id: 't1' })).mockResolvedValueOnce(trainerRow({ id: 't2' }));

        // Act
        const result = await service.create(classicInput({ vocabAssignmentIds: vocabIds(31) }), 'u1');

        // Assert
        expect(repo.inTransaction).toHaveBeenCalledTimes(1);
        expect(repo.create).toHaveBeenCalledTimes(2);
        expect(repo.create.mock.calls[0][0].name).toBe('Week 1 (1/2)');
        expect(repo.create.mock.calls[1][0].name).toBe('Week 1 (2/2)');
        expect(repo.create.mock.calls[0][0].vocabAssignments.create).toHaveLength(16);
        expect(repo.create.mock.calls[1][0].vocabAssignments.create).toHaveLength(15);
        expect(result.splitTrainerIds).toEqual(['t1', 't2']);
    });
});
