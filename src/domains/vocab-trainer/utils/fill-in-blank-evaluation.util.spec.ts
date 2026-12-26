import type { VocabWithTextTargets } from './type.util';
import { pairFillInBlankAnswers, toAnswerSubmissions, toFillInBlankEvaluations, toQuestionContent } from './fill-in-blank-evaluation.util';

const vocabWith = (id: string) => ({ id, textSource: id, textTargets: [] }) as unknown as VocabWithTextTargets;

describe('toQuestionContent (#17)', () => {
    test('trims the question text', () => {
        expect(toQuestionContent('  What is "one"?  ')).toBe('What is "one"?');
    });

    test('keeps the spaces inside the question text', () => {
        expect(toQuestionContent(' a  b ')).toBe('a  b');
    });

    test.each([[undefined], [null], [''], ['   ']])('returns null for %p', (value) => {
        expect(toQuestionContent(value)).toBeNull();
    });
});

describe('toAnswerSubmissions (#17)', () => {
    test('keeps every question with its content, and null when the client sent none', () => {
        // Arrange
        const answers = [
            { userAnswer: 'uno', systemAnswer: 'one', content: ' What is "one"? ' },
            { userAnswer: 'dos', systemAnswer: 'two' },
        ];

        // Act
        const stored = toAnswerSubmissions(answers);

        // Assert
        expect(stored).toEqual([
            { userAnswer: 'uno', systemAnswer: 'one', content: 'What is "one"?' },
            { userAnswer: 'dos', systemAnswer: 'two', content: null },
        ]);
    });
});

describe('toFillInBlankEvaluations (#17)', () => {
    test('carries the content of each matched answer and keeps the grading fields', () => {
        // Arrange
        const items = [
            {
                answerSubmission: { userAnswer: 'uno', systemAnswer: 'one', content: 'What is "one"?' },
                vocab: vocabWith('v1'),
                answerType: 'textTarget' as const,
            },
            {
                answerSubmission: { userAnswer: 'dos', systemAnswer: 'two' },
                vocab: vocabWith('v2'),
                answerType: 'textSource' as const,
            },
        ];

        // Act
        const evaluations = toFillInBlankEvaluations(items);

        // Assert
        expect(evaluations[0]).toMatchObject({ userAnswer: 'uno', systemAnswer: 'one', questionType: 'textTarget', vocabId: 'v1', content: 'What is "one"?' });
        expect(evaluations[1]).toMatchObject({ userAnswer: 'dos', systemAnswer: 'two', questionType: 'textSource', vocabId: 'v2', content: null });
    });
});

describe('pairFillInBlankAnswers (#17)', () => {
    const storedQuestions = [
        { correctAnswer: 'Xin chào', type: 'textSource' as const, content: 'What is "Hello"?', vocabId: 'v1' },
        { correctAnswer: 'Hello', type: 'textTarget' as const, content: 'What is "Xin chào"?', vocabId: 'v2' },
    ];

    test('grades against the stored correct answer, never the systemAnswer the client sent', () => {
        // Arrange: the client sends a wrong systemAnswer on purpose
        const inputs = [
            { userAnswer: 'Xin chào', content: 'What is "Hello"?' },
            { userAnswer: 'Hi', content: 'What is "Xin chào"?' },
        ];

        // Act
        const { answerSubmissions, items, unmatched } = pairFillInBlankAnswers(storedQuestions, inputs, [vocabWith('v1'), vocabWith('v2')]);

        // Assert
        expect(answerSubmissions).toEqual([
            { userAnswer: 'Xin chào', systemAnswer: 'Xin chào', content: 'What is "Hello"?' },
            { userAnswer: 'Hi', systemAnswer: 'Hello', content: 'What is "Xin chào"?' },
        ]);
        expect(items.map((item) => item.answerType)).toEqual(['textSource', 'textTarget']);
        expect(items.map((item) => item.vocab.id)).toEqual(['v1', 'v2']);
        expect(unmatched).toBe(0);
    });

    test('pairs by position, so a reordered input is graded against the wrong question', () => {
        // Arrange: answers in the opposite order
        const inputs = [{ userAnswer: 'Hello' }, { userAnswer: 'Xin chào' }];

        // Act
        const { answerSubmissions } = pairFillInBlankAnswers(storedQuestions, inputs, [vocabWith('v1'), vocabWith('v2')]);

        // Assert: the client must send answers in question order (the BE checks the count, not the order)
        expect(answerSubmissions.map((answer) => answer.systemAnswer)).toEqual(['Xin chào', 'Hello']);
        expect(answerSubmissions.map((answer) => answer.userAnswer)).toEqual(['Hello', 'Xin chào']);
    });

    test('counts a question as unmatched when its vocab is no longer assigned, and keeps its answer', () => {
        // Act
        const { answerSubmissions, items, unmatched } = pairFillInBlankAnswers(storedQuestions, [{ userAnswer: 'a' }, { userAnswer: 'b' }], [vocabWith('v2')]);

        // Assert
        expect(items.map((item) => item.vocab.id)).toEqual(['v2']);
        expect(unmatched).toBe(1);
        expect(answerSubmissions).toHaveLength(2);
    });

    test('stores null content when the client sent none', () => {
        // Act
        const { answerSubmissions } = pairFillInBlankAnswers(storedQuestions, [{ userAnswer: 'a' }, { userAnswer: 'b', content: '   ' }], [vocabWith('v1'), vocabWith('v2')]);

        // Assert
        expect(answerSubmissions.map((answer) => answer.content)).toEqual([null, null]);
    });
});
