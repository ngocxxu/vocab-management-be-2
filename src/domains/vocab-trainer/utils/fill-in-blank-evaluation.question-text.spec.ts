import { pairFillInBlankAnswers, type StoredFillInBlankQuestion } from './fill-in-blank-evaluation.util';

describe('pairFillInBlankAnswers carries the stored question text (#67)', () => {
    test('each item keeps the question text the server saved, so the grader does not use the answer phrase', () => {
        // Arrange
        const storedQuestions: StoredFillInBlankQuestion[] = [
            { correctAnswer: 'Xin chào', type: 'textTarget', content: 'What is the translation of "안녕하세요" in vi?', vocabId: 'vocab-1' },
        ];
        const wordTestInputs = [{ userAnswer: 'Xin chao', content: 'text the client sent' }];
        const vocabs = [{ id: 'vocab-1', textSource: 'Xin chào', sourceLanguageCode: 'vi', targetLanguageCode: 'ko', textTargets: [{ textTarget: '안녕하세요' }] }] as never;

        // Act
        const { items } = pairFillInBlankAnswers(storedQuestions, wordTestInputs, vocabs);

        // Assert
        expect(items[0]).toMatchObject({ questionText: 'What is the translation of "안녕하세요" in vi?' });
    });
});

describe('pairFillInBlankAnswers maps 20 mixed-direction questions to their own answers (#67)', () => {
    test('every question keeps its own vocab, direction and answer key, in both directions', () => {
        // Arrange: even numbers ask textSource (answer = target word), odd numbers ask textTarget (answer = source word).
        const storedQuestions: StoredFillInBlankQuestion[] = Array.from({ length: 20 }, (_, index) => ({
            correctAnswer: index % 2 === 0 ? `tgt-${index}` : `src-${index}`,
            type: index % 2 === 0 ? 'textSource' : 'textTarget',
            content: `q-${index}`,
            vocabId: `vocab-${index}`,
        }));
        const wordTestInputs = storedQuestions.map((_, index) => ({ userAnswer: `answer-${index}`, content: `q-${index}` }));
        const vocabs = storedQuestions.map((question, index) => ({
            id: `vocab-${index}`,
            textSource: `src-${index}`,
            sourceLanguageCode: 'vi',
            targetLanguageCode: 'ko',
            textTargets: [{ textTarget: `tgt-${index}` }],
        })) as never;

        // Act
        const { items, unmatched } = pairFillInBlankAnswers(storedQuestions, wordTestInputs, vocabs);

        // Assert
        expect(unmatched).toBe(0);
        expect(items).toHaveLength(20);
        items.forEach((item, index) => {
            expect(item.vocab.id).toBe(`vocab-${index}`);
            expect(item.answerType).toBe(storedQuestions[index].type);
            expect(item.answerSubmission.systemAnswer).toBe(storedQuestions[index].correctAnswer);
            expect(item.answerSubmission.userAnswer).toBe(`answer-${index}`);
            expect(item.questionText).toBe(`q-${index}`);
        });
    });
});
