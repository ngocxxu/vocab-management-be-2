import type { UpdateVocabTrainerInput, VocabTrainerDto } from '../dto';
import type { VocabTrainerRepository } from '../repositories';
import { FsrsDirection, QuestionType, TrainerMode, TrainerStatus, VocabTrainer } from '@prisma/client';
import { AiConflictException } from '../../ai/exceptions';
import { VocabTrainerBadRequestException, VocabTrainerConflictException, VocabTrainerWordNotFoundException } from '../exceptions';
import { VocabTrainerService } from './vocab-trainer.service';

function trainerRow(overrides: Partial<VocabTrainer> & { vocabIds?: string[] } = {}): VocabTrainer {
    const { vocabIds = [], ...rest } = overrides;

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
        lastExamSubmittedAt: null,
        fsrsDesiredRetention: 0.9,
        fsrsMaximumInterval: 36500,
        fsrsNewPerDay: null,
        fsrsDirections: [FsrsDirection.SOURCE_TO_TARGET],
        fsrsEndsAt: null,
        vocabAssignments: vocabIds.map((vocabId) => ({ vocabId })),
        results: [],
        attempt: null,
        ...rest,
    } as unknown as VocabTrainer;
}

function createFakes() {
    const repo = {
        update: jest.fn(),
        countOwnedVocabs: jest.fn((ids: string[]) => ids.length),
        findById: jest.fn(),
        findByIdWithVocabs: jest.fn(),
        create: jest.fn(),
        replaceVocabTrainerWordAssignments: jest.fn(),
        deleteTrainerWord: jest.fn(),
        updateVocabTrainerFields: jest.fn(),
        inTransaction: jest.fn().mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({})),
    };
    const aiService = { getActiveJobForTrainer: jest.fn().mockResolvedValue(null) };
    const fsrsRepository = {
        findVocabIdsWithTranslation: jest.fn((_tx: unknown, ids: string[]) => ids),
        createCards: jest.fn(),
    };
    const fsrsReminderService = { sync: jest.fn() };

    const service = new VocabTrainerService(
        repo as unknown as VocabTrainerRepository,
        aiService as never,
        {} as never,
        {} as never,
        fsrsRepository as never,
        {} as never,
        fsrsReminderService as never,
        {} as never,
        {} as never,
        {} as never,
    );

    return { service, repo, aiService, fsrsRepository, fsrsReminderService };
}

const range = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, index) => `v${from + index}`);

const edit = async (service: VocabTrainerService, trainer: VocabTrainer, vocabIds: string[]): Promise<VocabTrainerDto> =>
    service.update(trainer.id, { vocabAssignmentIds: vocabIds } as UpdateVocabTrainerInput, 'u1');

describe('VocabTrainerService.update: word rules', () => {
    it('lets a Classic test that was never submitted grow to 30 words and clears its saved questions', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10) });
        repo.findById.mockResolvedValue(existing);
        repo.replaceVocabTrainerWordAssignments.mockResolvedValue(existing);

        // Act
        const result = await edit(service, existing, range(0, 30));

        // Assert
        expect(repo.replaceVocabTrainerWordAssignments.mock.calls[0][4]).toHaveLength(30);
        expect(repo.updateVocabTrainerFields).toHaveBeenCalledWith('t1', { questionAnswers: [] }, expect.anything());
        expect(repo.create).not.toHaveBeenCalled();
        expect(result.splitTrainerIds).toBeUndefined();
    });

    it('rejects 31 words on a Classic test', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 30) });
        repo.findById.mockResolvedValue(existing);

        // Act / Assert
        await expect(edit(service, existing, range(0, 31))).rejects.toBeInstanceOf(VocabTrainerBadRequestException);
        expect(repo.replaceVocabTrainerWordAssignments).not.toHaveBeenCalled();
    });

    it('keeps a legacy test over 30 words at its size, but does not let it grow', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 40) });
        repo.findById.mockResolvedValue(existing);
        repo.replaceVocabTrainerWordAssignments.mockResolvedValue(existing);

        // Act / Assert: removing words is fine, adding one more is not
        await expect(edit(service, existing, range(0, 35))).resolves.toBeDefined();
        await expect(edit(service, existing, range(0, 41))).rejects.toBeInstanceOf(VocabTrainerBadRequestException);
    });

    it('locks the words of a Classic test that was already submitted', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10), lastExamSubmittedAt: new Date('2026-11-02T00:00:00.000Z') });
        repo.findById.mockResolvedValue(existing);

        // Act / Assert
        await expect(edit(service, existing, range(0, 11))).rejects.toBeInstanceOf(VocabTrainerConflictException);
        expect(repo.replaceVocabTrainerWordAssignments).not.toHaveBeenCalled();
    });

    it('allows a submitted Classic test to be saved with the same words in another order, without clearing questions', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10), lastExamSubmittedAt: new Date('2026-11-02T00:00:00.000Z') });
        repo.findById.mockResolvedValue(existing);
        repo.replaceVocabTrainerWordAssignments.mockResolvedValue(existing);

        // Act
        await edit(service, existing, [...range(0, 10)].reverse());

        // Assert
        expect(repo.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    it('blocks a word change while an AI job of the test is running', async () => {
        // Arrange
        const { service, repo, aiService } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10) });
        repo.findById.mockResolvedValue(existing);
        aiService.getActiveJobForTrainer.mockResolvedValue({ jobId: 'j1' });

        // Act / Assert
        await expect(edit(service, existing, range(0, 11))).rejects.toBeInstanceOf(AiConflictException);
        expect(repo.replaceVocabTrainerWordAssignments).not.toHaveBeenCalled();
    });

    it('blocks a question type change while an AI job of the test is running', async () => {
        // Arrange
        const { service, repo, aiService } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10) });
        repo.findById.mockResolvedValue(existing);
        aiService.getActiveJobForTrainer.mockResolvedValue({ jobId: 'j1' });

        // Act / Assert
        await expect(service.update('t1', { questionType: QuestionType.FILL_IN_THE_BLANK } as UpdateVocabTrainerInput, 'u1')).rejects.toBeInstanceOf(AiConflictException);
        expect(repo.update).not.toHaveBeenCalled();
    });

    it('lets a save keep the same question type while an AI job of the test is running', async () => {
        // Arrange
        const { service, repo, aiService } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10) });
        repo.findById.mockResolvedValue(existing);
        repo.update.mockResolvedValue(existing);
        aiService.getActiveJobForTrainer.mockResolvedValue({ jobId: 'j1' });

        // Act
        await service.update('t1', { questionType: QuestionType.MULTIPLE_CHOICE } as UpdateVocabTrainerInput, 'u1');

        // Assert
        expect(repo.update).toHaveBeenCalledTimes(1);
    });

    it('lets a question type change when no AI job of the test is running', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10) });
        repo.findById.mockResolvedValue(existing);
        repo.update.mockResolvedValue(existing);

        // Act
        await service.update('t1', { questionType: QuestionType.FILL_IN_THE_BLANK } as UpdateVocabTrainerInput, 'u1');

        // Assert
        expect(repo.update).toHaveBeenCalledWith('t1', expect.objectContaining({ questionType: QuestionType.FILL_IN_THE_BLANK }));
    });

    it('lets an FSRS test change words up to 30 and keeps its cards and reminder without a split', async () => {
        // Arrange
        const { service, repo, fsrsReminderService } = createFakes();
        const existing = trainerRow({ mode: TrainerMode.FSRS, vocabIds: range(0, 30) });
        repo.findById.mockResolvedValue(existing);
        repo.replaceVocabTrainerWordAssignments.mockResolvedValue(existing);

        // Act: swap one word for another, still 30
        const result = await edit(service, existing, [...range(1, 30), 'v99']);

        // Assert
        expect(repo.create).not.toHaveBeenCalled();
        expect(fsrsReminderService.sync).toHaveBeenCalledWith('u1', 't1');
        expect(result.splitTrainerIds).toBeUndefined();
    });

    it('rejects 31 words on an FSRS test', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ mode: TrainerMode.FSRS, vocabIds: range(0, 30) });
        repo.findById.mockResolvedValue(existing);

        // Act / Assert
        await expect(edit(service, existing, range(0, 31))).rejects.toBeInstanceOf(VocabTrainerBadRequestException);
    });

    it('locks removing a word from a submitted Classic test', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 10), lastExamSubmittedAt: new Date('2026-11-02T00:00:00.000Z') });
        repo.findById.mockResolvedValue(existing);

        // Act / Assert
        await expect(service.removeVocab('t1', 'v1', 'u1')).rejects.toBeInstanceOf(VocabTrainerConflictException);
        expect(repo.deleteTrainerWord).not.toHaveBeenCalled();
    });

    it('clears the saved questions when a word is removed from an FSRS test', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ mode: TrainerMode.FSRS, vocabIds: range(0, 5) });
        repo.findById.mockResolvedValue(existing);
        repo.findByIdWithVocabs.mockResolvedValue(existing);
        repo.deleteTrainerWord.mockResolvedValue(1);

        // Act
        await service.removeVocab('t1', 'v1', 'u1');

        // Assert
        expect(repo.updateVocabTrainerFields).toHaveBeenCalledWith('t1', { questionAnswers: [] }, expect.anything());
    });

    it('reports a word that is not in the test', async () => {
        // Arrange
        const { service, repo } = createFakes();
        const existing = trainerRow({ vocabIds: range(0, 5) });
        repo.findById.mockResolvedValue(existing);

        // Act / Assert
        await expect(service.removeVocab('t1', 'v99', 'u1')).rejects.toBeInstanceOf(VocabTrainerWordNotFoundException);
    });
});
