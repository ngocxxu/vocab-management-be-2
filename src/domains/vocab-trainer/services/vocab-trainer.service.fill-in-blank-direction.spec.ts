import { QuestionType, TrainerMode } from '@prisma/client';
import { VocabTrainerService } from './vocab-trainer.service';

const vocab = (id: string, textSource: string, targets: string[]) => ({
    id,
    textSource,
    sourceLanguageCode: 'en',
    targetLanguageCode: 'vi',
    textTargets: targets.map((textTarget) => ({ textTarget })),
});

/** Three words, one with two translations, so each direction has more than one choice to show. */
const VOCABS = [vocab('v1', 'hello', ['xin chao']), vocab('v2', 'cat', ['con meo', 'con mèo']), vocab('v3', 'dog', ['con cho'])];

/** A Classic fill-in-the-blank trainer with nothing saved yet, so the exam GET builds the questions. */
const unsavedTrainer = () => ({
    id: 'trainer-1',
    userId: 'user-1',
    name: 'test',
    mode: TrainerMode.CLASSIC,
    status: 'PENDING',
    questionType: QuestionType.FILL_IN_THE_BLANK,
    questionAnswers: [],
    questionsGeneratedAt: null,
    lastExamSubmittedAt: null,
    vocabAssignments: VOCABS.map((item) => ({ vocab: item })),
    results: [],
});

type SavedQuestion = { type: string; content: string; correctAnswer: string; vocabId: string };

const vocabById = (id: string) => {
    const item = VOCABS.find((candidate) => candidate.id === id);
    if (!item) {
        throw new Error(`unknown vocab ${id}`);
    }

    return item;
};

const setup = (settings: { fillInBlankDirection: string }, overrides: Record<string, unknown> = {}) => {
    const repository = {
        findByIdWithVocabs: jest.fn().mockResolvedValue({ ...unsavedTrainer(), ...overrides }),
        updateVocabTrainerFields: jest.fn().mockResolvedValue(unsavedTrainer()),
    };
    const classicSettingsService = { getSettings: jest.fn().mockResolvedValue(settings) };
    const service = new VocabTrainerService(
        repository as never,
        {} as never,
        {} as never,
        { info: jest.fn(), error: jest.fn(), warn: jest.fn() } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        classicSettingsService as never,
    );

    /** The questions the exam GET saved, in the order the learner sees them. */
    const savedQuestions = (): SavedQuestion[] => (repository.updateVocabTrainerFields.mock.calls[0][1] as { questionAnswers: SavedQuestion[] }).questionAnswers;

    return { service, repository, classicSettingsService, savedQuestions };
};

describe('VocabTrainerService.findOneAndExam builds fill-in-blank questions in the direction the user set', () => {
    test('SOURCE_TO_TARGET: every question asks the source word, and the answer is a translation of it', async () => {
        // Arrange
        const { service, savedQuestions } = setup({ fillInBlankDirection: 'SOURCE_TO_TARGET' });

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(savedQuestions()).toHaveLength(VOCABS.length);
        for (const question of savedQuestions()) {
            const item = vocabById(question.vocabId);
            expect(question.type).toBe('textSource');
            expect(item.textTargets.map((target) => target.textTarget)).toContain(question.correctAnswer);
            expect(question.content).toBe(`What is the translation of "${item.textSource}" in vi?`);
        }
    });

    test('TARGET_TO_SOURCE: every question asks a translation, and the answer is the source word', async () => {
        // Arrange
        const { service, savedQuestions } = setup({ fillInBlankDirection: 'TARGET_TO_SOURCE' });

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(savedQuestions()).toHaveLength(VOCABS.length);
        for (const question of savedQuestions()) {
            const item = vocabById(question.vocabId);
            const shownTarget = /"([^"]+)"/.exec(question.content)?.[1] ?? '';
            expect(question.type).toBe('textTarget');
            expect(question.correctAnswer).toBe(item.textSource);
            expect(item.textTargets.map((target) => target.textTarget)).toContain(shownTarget);
            expect(question.content).toBe(`What is the translation of "${shownTarget}" in en?`);
        }
    });

    test('MIXED: a draw below one half asks the source word for every question', async () => {
        // Arrange
        const { service, savedQuestions } = setup({ fillInBlankDirection: 'MIXED' });
        const random = jest.spyOn(Math, 'random').mockReturnValue(0.2);

        try {
            // Act
            await service.findOneAndExam('trainer-1', 'user-1');

            // Assert
            expect(savedQuestions().every((question) => question.type === 'textSource')).toBe(true);
        } finally {
            random.mockRestore();
        }
    });

    test('MIXED: a draw of one half or more asks the target word for every question', async () => {
        // Arrange
        const { service, savedQuestions } = setup({ fillInBlankDirection: 'MIXED' });
        const random = jest.spyOn(Math, 'random').mockReturnValue(0.8);

        try {
            // Act
            await service.findOneAndExam('trainer-1', 'user-1');

            // Assert
            expect(savedQuestions().every((question) => question.type === 'textTarget')).toBe(true);
        } finally {
            random.mockRestore();
        }
    });

    test.each([
        ['SOURCE_TO_TARGET', 'textTarget', 'textSource'],
        ['TARGET_TO_SOURCE', 'textSource', 'textTarget'],
    ])('%s: a saved set built for the other direction is built again, not shown', async (direction, savedType, expectedType) => {
        // Arrange: a set saved by an earlier exam load, not submitted yet, so it is not stale
        const { service, repository, savedQuestions } = setup(
            { fillInBlankDirection: direction },
            {
                questionAnswers: VOCABS.map((item) => ({ type: savedType, content: 'old', correctAnswer: 'old', vocabId: item.id })),
                questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
            },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledTimes(1);
        expect(savedQuestions()).toHaveLength(VOCABS.length);
        expect(savedQuestions().every((question) => question.type === expectedType)).toBe(true);
    });

    test('SOURCE_TO_TARGET: a saved set that already asks the source word is kept and not built again', async () => {
        // Arrange
        const { service, repository } = setup(
            { fillInBlankDirection: 'SOURCE_TO_TARGET' },
            {
                questionAnswers: VOCABS.map((item) => ({ type: 'textSource', content: 'kept', correctAnswer: 'kept', vocabId: item.id })),
                questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
            },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('MIXED keeps a saved set that has both kinds of question', async () => {
        // Arrange: one source question and two translation questions, made and not submitted
        const { service, repository } = setup(
            { fillInBlankDirection: 'MIXED' },
            {
                questionAnswers: VOCABS.map((item, index) => ({ type: index === 0 ? 'textSource' : 'textTarget', content: 'kept', correctAnswer: 'kept', vocabId: item.id })),
                questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
            },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('MIXED rebuilds a saved set of one kind when the learner has not submitted it yet', async () => {
        // Arrange: every question asks a translation, and no exam was ever submitted
        const { service, repository, savedQuestions } = setup(
            { fillInBlankDirection: 'MIXED' },
            {
                questionAnswers: VOCABS.map((item) => ({ type: 'textTarget', content: 'old', correctAnswer: 'old', vocabId: item.id })),
                questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
            },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledTimes(1);
        expect(savedQuestions()).toHaveLength(VOCABS.length);
    });

    test('MIXED rebuilds a one-kind set made after the last submit, since that set is not submitted yet', async () => {
        // Arrange: an earlier exam was submitted, then this set was made
        const { service, repository } = setup(
            { fillInBlankDirection: 'MIXED' },
            {
                questionAnswers: VOCABS.map((item) => ({ type: 'textSource', content: 'old', correctAnswer: 'old', vocabId: item.id })),
                questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
                lastExamSubmittedAt: new Date('2026-12-19T09:00:00.000Z'),
            },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledTimes(1);
    });

    test('MIXED keeps a saved set of one question, since one question cannot have two kinds', async () => {
        // Arrange
        const { service, repository } = setup(
            { fillInBlankDirection: 'MIXED' },
            {
                questionAnswers: [{ type: 'textTarget', content: 'kept', correctAnswer: 'kept', vocabId: VOCABS[0].id }],
                questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
            },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('reads the direction of the trainer owner when it builds the questions', async () => {
        // Arrange
        const { service, classicSettingsService } = setup({ fillInBlankDirection: 'MIXED' });

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(classicSettingsService.getSettings).toHaveBeenCalledWith('user-1');
    });
});

describe('Keep set: a submitted fill-in-the-blank set is served as saved on every load', () => {
    const submittedAt = { lastExamSubmittedAt: new Date('2026-12-21T09:00:00.000Z'), questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z') };
    const savedAs = (type: string) => VOCABS.map((item) => ({ type, content: 'kept', correctAnswer: 'kept', vocabId: item.id }));

    test.each(['SOURCE_TO_TARGET', 'TARGET_TO_SOURCE', 'MIXED'])('%s: a submitted set is not built again', async (direction) => {
        // Arrange: every question asks a translation. That is the wrong kind for SOURCE_TO_TARGET, and one kind for MIXED.
        const { service, repository } = setup({ fillInBlankDirection: direction }, { questionAnswers: savedAs('textTarget'), ...submittedAt });

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('a submitted set whose generation time is missing (older row) is not built again', async () => {
        // Arrange
        const { service, repository } = setup(
            { fillInBlankDirection: 'SOURCE_TO_TARGET' },
            { questionAnswers: savedAs('textSource'), lastExamSubmittedAt: submittedAt.lastExamSubmittedAt, questionsGeneratedAt: null },
        );

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    test('a submitted set of another shape (multiple choice, no vocabId) is still built again', async () => {
        // Arrange
        const multipleChoice = VOCABS.map(() => ({ type: 'textTarget', content: 'old', correctAnswer: 'old', options: [{ label: 'A', value: 'a' }] }));
        const { service, repository } = setup({ fillInBlankDirection: 'MIXED' }, { questionAnswers: multipleChoice, ...submittedAt });

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledTimes(1);
    });

    test('a submitted set with a broken item is still built again', async () => {
        // Arrange
        const { service, repository } = setup({ fillInBlankDirection: 'MIXED' }, { questionAnswers: [null, ...savedAs('textSource')], ...submittedAt });

        // Act
        await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledTimes(1);
    });
});
