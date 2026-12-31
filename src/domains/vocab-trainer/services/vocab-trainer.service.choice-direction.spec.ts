import { QuestionType, TrainerMode } from '@prisma/client';
import { VocabTrainerService } from './vocab-trainer.service';

const VOCABS = [
    { id: 'v1', textSource: 'hello', sourceLanguageCode: 'en', targetLanguageCode: 'vi', textTargets: [{ textTarget: 'xin chao' }] },
    { id: 'v2', textSource: 'cat', sourceLanguageCode: 'en', targetLanguageCode: 'vi', textTargets: [{ textTarget: 'con meo' }] },
];

/** A Classic trainer with nothing usable saved yet, unless the test sets `questionAnswers` itself. */
const trainerOf = (questionType: QuestionType, overrides: Record<string, unknown> = {}) => ({
    id: 'trainer-1',
    userId: 'user-1',
    name: 'test',
    mode: TrainerMode.CLASSIC,
    status: 'PENDING',
    questionType,
    questionAnswers: [],
    questionsGeneratedAt: null,
    lastExamSubmittedAt: null,
    vocabAssignments: VOCABS.map((vocab) => ({ vocab })),
    results: [],
    ...overrides,
});

const setup = (trainer: ReturnType<typeof trainerOf>, direction: string) => {
    const repository = {
        findByIdWithVocabs: jest.fn().mockResolvedValue(trainer),
        updateVocabTrainerFields: jest.fn().mockResolvedValue(trainer),
    };
    const aiService = {
        queueMultipleChoiceGeneration: jest.fn().mockResolvedValue({ jobId: 'job-mc' }),
        queueFillInBlankChoiceGeneration: jest.fn().mockResolvedValue({ jobId: 'job-cloze' }),
    };
    const classicSettingsService = { getSettings: jest.fn().mockResolvedValue({ direction }) };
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
        classicSettingsService as never,
    );

    return { service, repository, aiService, classicSettingsService };
};

describe('VocabTrainerService.findOneAndExam follows the Classic direction for choice questions', () => {
    test('multiple choice: a saved set of the other direction is made again with the setting', async () => {
        // Arrange: saved set asks the target word, setting asks the source word
        const saved = [{ type: 'textSource', content: 'q', correctAnswer: 'x', options: [] }];
        const { service, aiService } = setup(trainerOf(QuestionType.MULTIPLE_CHOICE, { questionAnswers: saved, questionsGeneratedAt: new Date() }), 'SOURCE_TO_TARGET');

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueMultipleChoiceGeneration).toHaveBeenCalledWith(expect.objectContaining({ direction: 'SOURCE_TO_TARGET' }));
    });

    test('multiple choice: a saved set that already fits the setting is kept', async () => {
        // Arrange
        const saved = [{ type: 'textTarget', content: 'q', correctAnswer: 'x', options: [] }];
        const { service, aiService } = setup(trainerOf(QuestionType.MULTIPLE_CHOICE, { questionAnswers: saved, questionsGeneratedAt: new Date() }), 'SOURCE_TO_TARGET');

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueMultipleChoiceGeneration).not.toHaveBeenCalled();
    });

    test('fill in the blank choice: a saved set of the other direction is made again with the setting', async () => {
        // Arrange: saved set answers with the source word, setting asks for a target-language answer
        const saved = [{ type: 'textSource', content: 'q', correctAnswer: 'x', options: [] }];
        const { service, aiService } = setup(trainerOf(QuestionType.FILL_IN_BLANK_CHOICE, { questionAnswers: saved, questionsGeneratedAt: new Date() }), 'TARGET_TO_SOURCE');

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(aiService.queueFillInBlankChoiceGeneration).toHaveBeenCalledWith(expect.objectContaining({ direction: 'TARGET_TO_SOURCE' }));
    });
});

describe('VocabTrainerService.findOneAndExam flip card direction', () => {
    test('a Classic flip card asks the source word on every card under SOURCE_TO_TARGET', async () => {
        // Arrange
        const { service } = setup(trainerOf(QuestionType.FLIP_CARD), 'SOURCE_TO_TARGET');

        // Act
        const dto = await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        const cards = (dto as unknown as { questionAnswers: Array<{ frontText: string[] }> }).questionAnswers;
        // The cards are shuffled, so each card is checked on its own.
        expect(cards).toHaveLength(2);
        for (const card of cards) {
            expect(['hello', 'cat']).toContain(card.frontText[0]);
        }
    });

    test('a Classic flip card asks the translation on every card under TARGET_TO_SOURCE', async () => {
        // Arrange
        const { service } = setup(trainerOf(QuestionType.FLIP_CARD), 'TARGET_TO_SOURCE');

        // Act
        const dto = await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        const cards = (dto as unknown as { questionAnswers: Array<{ frontText: string[] }> }).questionAnswers;
        expect(cards).toHaveLength(2);
        for (const card of cards) {
            expect(['xin chao', 'con meo']).toContain(card.frontText[0]);
        }
    });

    test('an FSRS flip card does not read the Classic setting', async () => {
        // Arrange
        const { service, classicSettingsService } = setup(trainerOf(QuestionType.FLIP_CARD, { mode: TrainerMode.FSRS }), 'SOURCE_TO_TARGET');

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(classicSettingsService.getSettings).not.toHaveBeenCalled();
    });
});
