import { QuestionType, TrainerMode } from '@prisma/client';
import { VocabTrainerService } from './vocab-trainer.service';

const SUBMITTED_AT = new Date('2026-12-20T10:00:00.000Z');

const savedQuestions = [{ question: 'q1', options: [{ value: 'a' }], answer: 'a' }];

/** A trainer row as the repository returns it, with one vocab. Only the fields the exam GET reads are set. */
const trainerRow = (overrides: Record<string, unknown>) => ({
    id: 'trainer-1',
    userId: 'user-1',
    name: 'test',
    mode: TrainerMode.CLASSIC,
    status: 'FAILED',
    questionType: QuestionType.MULTIPLE_CHOICE,
    questionAnswers: savedQuestions,
    lastExamSubmittedAt: SUBMITTED_AT,
    vocabAssignments: [{ vocab: { id: 'v1', word: 'hello', textTargets: [] } }],
    results: [],
    ...overrides,
});

const setup = (row: ReturnType<typeof trainerRow>) => {
    const repository = {
        findByIdWithVocabs: jest.fn().mockResolvedValue(row),
        updateVocabTrainerFields: jest.fn().mockResolvedValue(row),
    };
    const aiService = {
        queueMultipleChoiceGeneration: jest.fn().mockResolvedValue({ jobId: 'job-mc' }),
        queueFillInBlankChoiceGeneration: jest.fn().mockResolvedValue({ jobId: 'job-fib' }),
    };
    const service = new VocabTrainerService(
        repository as never,
        aiService as never,
        {} as never,
        { info: jest.fn(), error: jest.fn(), warn: jest.fn() } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { getSettings: jest.fn().mockResolvedValue({ fillInBlankDirection: 'MIXED' }) } as never,
    );

    return { service, repository, aiService };
};

describe('VocabTrainerService.findOneAndExam regenerates questions after a submit', () => {
    test('multiple choice: after a submit, regeneration clears the old questions and queues new ones', async () => {
        // Arrange
        const { service, repository, aiService } = setup(trainerRow({}));

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueMultipleChoiceGeneration).toHaveBeenCalledTimes(1);
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledWith('trainer-1', { questionAnswers: [] });
    });

    test('multiple choice: questions made again after the submit are kept, so opening the exam does not make them a second time', async () => {
        // Arrange
        const { service, repository, aiService } = setup(trainerRow({ questionsGeneratedAt: new Date('2026-12-20T11:00:00.000Z') }));

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueMultipleChoiceGeneration).not.toHaveBeenCalled();
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('multiple choice: with saved questions and no submit yet, nothing is regenerated or reset', async () => {
        // Arrange
        const { service, repository, aiService } = setup(trainerRow({ lastExamSubmittedAt: null }));

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueMultipleChoiceGeneration).not.toHaveBeenCalled();
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('fill-in-blank choice: after a submit, regeneration clears the old questions and queues new ones', async () => {
        // Arrange
        const { service, repository, aiService } = setup(trainerRow({ questionType: QuestionType.FILL_IN_BLANK_CHOICE }));

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueFillInBlankChoiceGeneration).toHaveBeenCalledTimes(1);
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledWith('trainer-1', { questionAnswers: [] });
    });
});

describe('VocabTrainerService.findOneAndExam saves typed fill-in-blank questions (the submit checks them)', () => {
    const typedVocab = { id: 'v1', textSource: 'hello', sourceLanguageCode: 'en', targetLanguageCode: 'vi', textTargets: [{ textTarget: 'xin chao' }] };
    const typedRow = (overrides: Record<string, unknown>) => trainerRow({ questionType: QuestionType.FILL_IN_THE_BLANK, vocabAssignments: [{ vocab: typedVocab }], ...overrides });

    test('first exam load saves the questions it builds, so the submit has an answer key to check against', async () => {
        // Arrange
        const { service, repository } = setup(typedRow({ questionAnswers: [], lastExamSubmittedAt: null }));

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledWith(
            'trainer-1',
            expect.objectContaining({
                questionAnswers: [expect.objectContaining({ vocabId: 'v1', content: expect.any(String), correctAnswer: expect.any(String) })],
                questionsGeneratedAt: expect.any(Date),
            }),
        );
    });

    test('a saved set that is still fresh is kept as it is, and is not drawn again on the next load', async () => {
        // Arrange
        const saved = [{ correctAnswer: 'xin chao', type: 'textTarget', content: 'What is "xin chao"?', vocabId: 'v1' }];
        const row = typedRow({ questionAnswers: saved, lastExamSubmittedAt: null, questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z') });
        const { service, repository } = setup(row);

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
        expect(row.questionAnswers).toEqual(saved);
    });

    test('after a submit, the saved fill-in-the-blank set is kept as saved (Keep set)', async () => {
        // Arrange
        const saved = [{ correctAnswer: 'xin chao', type: 'textTarget', content: 'What is "xin chao"?', vocabId: 'v1' }];
        const { service, repository } = setup(typedRow({ questionAnswers: saved, questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z') }));

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });
});
