import { TrainerStatus } from '@prisma/client';
import { evaluateMultipleChoiceAnswers } from './constant.util';

describe('evaluateMultipleChoiceAnswers', () => {
    test('counts a pick as right only when it equals that question correct answer', () => {
        // Arrange
        const checks = [
            { correctAnswer: 'Xin chào', userSelected: 'Xin chào' },
            { correctAnswer: 'Tạm biệt', userSelected: 'Xin chào' },
        ];

        // Act
        const { createResults, correctAnswers } = evaluateMultipleChoiceAnswers('trainer-1', checks);

        // Assert
        expect(correctAnswers).toBe(1);
        expect(createResults.map((row) => row.status)).toEqual([TrainerStatus.PASSED, TrainerStatus.FAILED]);
    });

    test('does not count a wrong pick just because it is the correct answer of another question', () => {
        // Arrange: question 1 is answered with the answer of question 2. Question 2 is answered with its own answer.
        const checks = [
            { correctAnswer: 'A', userSelected: 'B' },
            { correctAnswer: 'B', userSelected: 'B' },
        ];

        // Act
        const { correctAnswers } = evaluateMultipleChoiceAnswers('trainer-1', checks);

        // Assert
        expect(correctAnswers).toBe(1);
    });

    test('stores the server correct answer as the system answer, and the vocab id of that answer', () => {
        // Arrange
        const checks = [{ correctAnswer: 'Xin chào', userSelected: 'Tạm biệt' }];
        const vocabIdMap = new Map([['Xin chào', 'vocab-1']]);

        // Act
        const { createResults } = evaluateMultipleChoiceAnswers('trainer-1', checks, vocabIdMap);

        // Assert
        expect(createResults[0]).toMatchObject({ systemSelected: 'Xin chào', userSelected: 'Tạm biệt', vocabId: 'vocab-1', status: TrainerStatus.FAILED });
    });
});
