import { isExamStale } from './saved-questions.util';

const SUBMITTED = new Date('2026-12-20T10:00:00.000Z');
const BEFORE_SUBMIT = new Date('2026-12-20T09:00:00.000Z');
const AFTER_SUBMIT = new Date('2026-12-20T11:00:00.000Z');

describe('isExamStale', () => {
    test('a trainer never submitted has no stale questions, even without a generation time', () => {
        // Arrange
        const trainer = { lastExamSubmittedAt: null, questionsGeneratedAt: null };

        // Act
        const stale = isExamStale(trainer);

        // Assert
        expect(stale).toBe(false);
    });

    test('submitted, and the questions have no generation time yet: stale', () => {
        // Arrange
        const trainer = { lastExamSubmittedAt: SUBMITTED, questionsGeneratedAt: null };

        // Act
        const stale = isExamStale(trainer);

        // Assert
        expect(stale).toBe(true);
    });

    test('submitted, and the questions were made before the submit: stale', () => {
        // Arrange
        const trainer = { lastExamSubmittedAt: SUBMITTED, questionsGeneratedAt: BEFORE_SUBMIT };

        // Act
        const stale = isExamStale(trainer);

        // Assert
        expect(stale).toBe(true);
    });

    test('submitted, and the questions were made after the submit: not stale, so they open as Start exam', () => {
        // Arrange
        const trainer = { lastExamSubmittedAt: SUBMITTED, questionsGeneratedAt: AFTER_SUBMIT };

        // Act
        const stale = isExamStale(trainer);

        // Assert
        expect(stale).toBe(false);
    });

    test('a missing generation time (older rows) counts as no generation time: stale when submitted', () => {
        // Arrange
        const trainer = { lastExamSubmittedAt: SUBMITTED };

        // Act
        const stale = isExamStale(trainer);

        // Assert
        expect(stale).toBe(true);
    });
});
