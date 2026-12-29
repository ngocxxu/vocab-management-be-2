import { QuestionType } from '@prisma/client';
import { keepsSubmittedFillInBlank, pickAsksSource, savedFillInBlankFits } from './fill-in-blank-direction.util';

describe('pickAsksSource', () => {
    test('SOURCE_TO_TARGET always asks the source word, without a random draw', () => {
        // Arrange
        const random = jest.fn(() => 0.9);

        // Act
        const asksSource = pickAsksSource('SOURCE_TO_TARGET', random);

        // Assert
        expect(asksSource).toBe(true);
        expect(random).not.toHaveBeenCalled();
    });

    test('TARGET_TO_SOURCE always asks the target word, without a random draw', () => {
        // Arrange
        const random = jest.fn(() => 0.1);

        // Act
        const asksSource = pickAsksSource('TARGET_TO_SOURCE', random);

        // Assert
        expect(asksSource).toBe(false);
        expect(random).not.toHaveBeenCalled();
    });

    test.each([
        ['below one half', 0.2, true],
        ['at one half', 0.5, false],
        ['above one half', 0.8, false],
    ])('MIXED keeps the random choice: a draw %s', (_name, draw, expected) => {
        // Act
        const asksSource = pickAsksSource('MIXED', () => draw);

        // Assert
        expect(asksSource).toBe(expected);
    });
});

describe('savedFillInBlankFits', () => {
    const savedSet = (...types: string[]) => types.map((type, index) => ({ type, content: `q${index}`, correctAnswer: 'a', vocabId: `v${index}` }));

    test('a set of source questions fits SOURCE_TO_TARGET', () => {
        expect(savedFillInBlankFits(savedSet('textSource', 'textSource'), 'SOURCE_TO_TARGET')).toBe(true);
    });

    test('a set of translation questions fits TARGET_TO_SOURCE', () => {
        expect(savedFillInBlankFits(savedSet('textTarget', 'textTarget'), 'TARGET_TO_SOURCE')).toBe(true);
    });

    test('one question of the other kind makes a set not fit a fixed direction', () => {
        expect(savedFillInBlankFits(savedSet('textSource', 'textTarget'), 'SOURCE_TO_TARGET')).toBe(false);
        expect(savedFillInBlankFits(savedSet('textSource', 'textTarget'), 'TARGET_TO_SOURCE')).toBe(false);
    });

    test('a set of multiple-choice questions (options, no vocabId) fits no direction', () => {
        const multipleChoice = [{ type: 'textTarget', content: 'q', correctAnswer: 'a', options: [{ label: 'A', value: 'a' }] }];

        expect(savedFillInBlankFits(multipleChoice, 'TARGET_TO_SOURCE')).toBe(false);
        expect(savedFillInBlankFits(multipleChoice, 'MIXED')).toBe(false);
    });

    test('MIXED keeps a saved set that has both kinds of question', () => {
        expect(savedFillInBlankFits(savedSet('textSource', 'textTarget', 'textSource'), 'MIXED')).toBe(true);
    });

    test.each([
        ['source questions', ['textSource', 'textSource']],
        ['translation questions', ['textTarget', 'textTarget', 'textTarget']],
    ])('MIXED does not keep a saved set of only %s', (_name, types) => {
        expect(savedFillInBlankFits(savedSet(...types), 'MIXED')).toBe(false);
    });

    test('MIXED keeps a saved set of one question, since one question cannot have two kinds', () => {
        expect(savedFillInBlankFits(savedSet('textTarget'), 'MIXED')).toBe(true);
    });

    test.each([
        ['not a list', 'oops'],
        ['a list with a value that is not a question', [null, 'textSource']],
        ['a list with an unknown question type', [{ type: 'textSource' }, { type: 'sideways' }]],
    ])('MIXED does not fit %s', (_name, value) => {
        expect(savedFillInBlankFits(value, 'MIXED')).toBe(false);
    });

    test.each([
        ['not a list', 'oops'],
        ['a list with a value that is not a question', [null, 'textSource']],
    ])('%s does not fit a fixed direction', (_name, value) => {
        expect(savedFillInBlankFits(value, 'SOURCE_TO_TARGET')).toBe(false);
    });
});

describe('keepsSubmittedFillInBlank', () => {
    const fillInBlankSet = [
        { type: 'textSource', content: 'What is the translation of "hello"?', correctAnswer: 'xin chao', vocabId: 'v1' },
        { type: 'textTarget', content: 'What is the translation of "xin chao"?', correctAnswer: 'hello', vocabId: 'v2' },
    ];
    const submitted = {
        questionType: QuestionType.FILL_IN_THE_BLANK,
        questionAnswers: fillInBlankSet,
        lastExamSubmittedAt: new Date('2026-12-21T09:00:00.000Z'),
        questionsGeneratedAt: new Date('2026-12-20T09:00:00.000Z'),
    };

    test('keeps a submitted fill-in-the-blank set', () => {
        expect(keepsSubmittedFillInBlank(submitted)).toBe(true);
    });

    test('keeps a submitted set whose generation time is missing (older rows)', () => {
        expect(keepsSubmittedFillInBlank({ ...submitted, questionsGeneratedAt: null })).toBe(true);
    });

    test('does not keep a set that was not submitted yet, so it still follows the setting', () => {
        expect(keepsSubmittedFillInBlank({ ...submitted, lastExamSubmittedAt: null })).toBe(false);
        expect(keepsSubmittedFillInBlank({ ...submitted, lastExamSubmittedAt: new Date('2026-12-19T09:00:00.000Z') })).toBe(false);
    });

    test('does not keep a submitted set of another question type', () => {
        expect(keepsSubmittedFillInBlank({ ...submitted, questionType: QuestionType.MULTIPLE_CHOICE })).toBe(false);
    });

    test('does not keep a submitted set in another shape, or with a broken item', () => {
        const multipleChoice = [{ type: 'textTarget', content: 'q', correctAnswer: 'a', options: [{ label: 'A', value: 'a' }] }];

        expect(keepsSubmittedFillInBlank({ ...submitted, questionAnswers: multipleChoice })).toBe(false);
        expect(keepsSubmittedFillInBlank({ ...submitted, questionAnswers: [null, ...fillInBlankSet] })).toBe(false);
    });
});
