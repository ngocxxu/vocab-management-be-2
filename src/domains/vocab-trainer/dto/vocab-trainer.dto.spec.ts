import { QuestionType, TrainerMode, TrainerStatus, VocabTrainer } from '@prisma/client';
import { PASS_RULES } from '../utils/pass-rules.util';
import { VocabTrainerDto } from './vocab-trainer.dto';

describe('VocabTrainerDto', () => {
    test('exposes the fail streak that asks the reminder question, taken from PASS_RULES', () => {
        // Arrange
        const entity = {
            id: 'trainer-1',
            name: 'Week 1',
            status: TrainerStatus.PENDING,
            questionType: QuestionType.MULTIPLE_CHOICE,
            mode: TrainerMode.CLASSIC,
            questionAnswers: [],
        } as unknown as VocabTrainer;

        // Act
        const dto = new VocabTrainerDto(entity);

        // Assert
        expect(dto.reminderFailStreakForPrompt).toBe(PASS_RULES.failStreakForPrompt);
    });

    const baseEntity = {
        id: 'trainer-1',
        name: 'Week 1',
        status: TrainerStatus.PENDING,
        questionType: QuestionType.FILL_IN_THE_BLANK,
        mode: TrainerMode.CLASSIC,
        questionAnswers: [],
    };

    test('lists the time and grading state of the latest AI submit, and flags a failed grading (BE-3, BE-7)', () => {
        // Arrange
        const submittedAt = new Date('2026-11-23T10:00:00.000Z');
        const entity = { ...baseEntity, attempt: { submittedAt, gradingStatus: 'grading_failed', regradeCount: 1 } } as unknown as VocabTrainer;

        // Act
        const dto = new VocabTrainerDto(entity);

        // Assert
        expect(dto.lastSubmittedAt).toEqual(submittedAt);
        expect(dto.gradingStatus).toBe('grading_failed');
        expect(dto.regradeCount).toBe(1);
    });

    test('has no submit fields when the trainer was never AI-graded', () => {
        // Arrange
        const entity = { ...baseEntity, attempt: null } as unknown as VocabTrainer;

        // Act
        const dto = new VocabTrainerDto(entity);

        // Assert
        expect(dto.lastSubmittedAt).toBeNull();
        expect(dto.gradingStatus).toBeNull();
        expect(dto.regradeCount).toBe(0);
    });

    describe('hasUsableQuestions', () => {
        const savedQuestions = [{ speaker: 'A', text: 'hello' }];

        test('is true when questions were saved and the trainer was not submitted since (Start exam)', () => {
            // Arrange
            const entity = { ...baseEntity, questionType: QuestionType.TRANSLATION_AUDIO, questionAnswers: savedQuestions, lastExamSubmittedAt: null } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.hasUsableQuestions).toBe(true);
        });

        test('is false after a submit, because the next exam regenerates the questions (Create test)', () => {
            // Arrange
            const entity = {
                ...baseEntity,
                questionType: QuestionType.TRANSLATION_AUDIO,
                questionAnswers: savedQuestions,
                lastExamSubmittedAt: new Date('2026-11-23T10:00:00.000Z'),
            } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.hasUsableQuestions).toBe(false);
        });

        test('a submitted fill-in-the-blank set stays usable, so the list shows Start exam (Keep set)', () => {
            // Arrange
            const entity = {
                ...baseEntity,
                questionType: QuestionType.FILL_IN_THE_BLANK,
                questionAnswers: [{ type: 'textSource', content: 'q', correctAnswer: 'a', vocabId: 'v1' }],
                questionsGeneratedAt: new Date('2026-11-22T09:00:00.000Z'),
                lastExamSubmittedAt: new Date('2026-11-23T10:00:00.000Z'),
            } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.hasUsableQuestions).toBe(true);
        });

        test('a submitted fill-in-the-blank set in another shape is not usable, so the list shows Create test', () => {
            // Arrange
            const entity = {
                ...baseEntity,
                questionType: QuestionType.FILL_IN_THE_BLANK,
                questionAnswers: [{ type: 'textSource', content: 'q', correctAnswer: 'a', options: [{ label: 'A', value: 'a' }] }],
                questionsGeneratedAt: new Date('2026-11-22T09:00:00.000Z'),
                lastExamSubmittedAt: new Date('2026-11-23T10:00:00.000Z'),
            } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.hasUsableQuestions).toBe(false);
        });

        test('saved questions made after the last submit are usable, so the list shows Start exam', () => {
            // Arrange
            const entity = {
                ...baseEntity,
                questionType: QuestionType.TRANSLATION_AUDIO,
                questionAnswers: savedQuestions,
                lastExamSubmittedAt: new Date('2026-11-23T10:00:00.000Z'),
                questionsGeneratedAt: new Date('2026-11-23T11:00:00.000Z'),
            } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.hasUsableQuestions).toBe(true);
        });

        test('is false when no questions are saved', () => {
            // Arrange
            const entity = { ...baseEntity, questionType: QuestionType.TRANSLATION_AUDIO, questionAnswers: [], lastExamSubmittedAt: null } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.hasUsableQuestions).toBe(false);
        });
    });
});

describe('VocabTrainerDto.questionAnswers for fill-in-blank-choice', () => {
    test('keeps content and options of each saved question, and does not send the correct answer', () => {
        // Arrange
        const savedQuestion = {
            correctAnswer: 'Xin chào',
            type: 'textSource',
            content: 'Choose the meaning of "Hello"',
            options: [
                { label: '1', value: 'Xin chào' },
                { label: '2', value: 'Tạm biệt' },
            ],
        };
        const entity = {
            id: 'trainer-1',
            name: 'Week 1',
            status: TrainerStatus.PENDING,
            questionType: QuestionType.FILL_IN_BLANK_CHOICE,
            mode: TrainerMode.CLASSIC,
            questionAnswers: [savedQuestion],
            lastExamSubmittedAt: null,
        } as unknown as VocabTrainer;

        // Act
        const dto = new VocabTrainerDto(entity);

        // Assert
        expect(dto.questionAnswers).toEqual([{ type: savedQuestion.type, content: savedQuestion.content, options: savedQuestion.options }]);
        expect(dto.questionAnswers?.[0]).not.toHaveProperty('correctAnswer');
    });
});

describe('VocabTrainerDto.wordsLocked', () => {
    const entityWith = (overrides: Partial<VocabTrainer>): VocabTrainer =>
        ({
            id: 'trainer-1',
            name: 'Week 1',
            status: TrainerStatus.PENDING,
            questionType: QuestionType.MULTIPLE_CHOICE,
            mode: TrainerMode.CLASSIC,
            userId: 'user-1',
            reminderTime: 0,
            countTime: 0,
            setCountTime: 0,
            reminderDisabled: false,
            reminderRepeat: 0,
            reminderLastRemind: new Date('2026-11-01T00:00:00.000Z'),
            lastExamSubmittedAt: null,
            vocabAssignments: [],
            results: [],
            attempt: null,
            ...overrides,
        }) as unknown as VocabTrainer;

    test('is true for a Classic test that was submitted, even when it has no AI attempt', () => {
        // Arrange
        const entity = entityWith({ lastExamSubmittedAt: new Date('2026-11-02T00:00:00.000Z') });

        // Act
        const dto = new VocabTrainerDto(entity);

        // Assert
        expect(dto.wordsLocked).toBe(true);
        expect(dto.lastSubmittedAt).toBeNull();
    });

    test('is false for a Classic test that was never submitted', () => {
        // Arrange / Act / Assert
        expect(new VocabTrainerDto(entityWith({})).wordsLocked).toBe(false);
    });

    test('is false for an FSRS test, even after a submit', () => {
        // Arrange
        const entity = entityWith({ mode: TrainerMode.FSRS, lastExamSubmittedAt: new Date('2026-11-02T00:00:00.000Z') });

        // Act / Assert
        expect(new VocabTrainerDto(entity).wordsLocked).toBe(false);
    });
});
