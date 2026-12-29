import { QuestionType, TrainerMode, TrainerStatus, VocabTrainer } from '@prisma/client';
import { VocabTrainerDto } from './vocab-trainer.dto';

// #67: answers of these types are paired with the saved questions by position, so the order sent must be the saved order.
const twentySavedQuestions = () =>
    Array.from({ length: 20 }, (_, index) => ({
        correctAnswer: `answer-${index}`,
        type: 'textSource',
        content: `question-${index}`,
        vocabId: `vocab-${index}`,
        options: [
            { label: '1', value: `answer-${index}` },
            { label: '2', value: `other-${index}` },
        ],
    }));

describe('VocabTrainerDto.questionAnswers keeps the saved order for position-graded types (#67)', () => {
    test.each([QuestionType.MULTIPLE_CHOICE, QuestionType.FILL_IN_BLANK_CHOICE, QuestionType.FILL_IN_THE_BLANK])(
        '%s: the exam returns the questions in the saved order, not a random one',
        (questionType) => {
            // Arrange
            const saved = twentySavedQuestions();
            const entity = {
                id: 'trainer-1',
                name: 'Week 1',
                status: TrainerStatus.PENDING,
                questionType,
                mode: TrainerMode.CLASSIC,
                questionAnswers: saved,
                lastExamSubmittedAt: null,
            } as unknown as VocabTrainer;

            // Act
            const dto = new VocabTrainerDto(entity);

            // Assert
            expect(dto.questionAnswers?.map((question) => (question as { content: string }).content)).toEqual(saved.map((question) => question.content));
        },
    );
});
