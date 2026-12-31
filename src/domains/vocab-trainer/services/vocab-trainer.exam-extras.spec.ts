import { QuestionType, TrainerMode } from '@prisma/client';
import { VocabTrainerService } from './vocab-trainer.service';

const assignment = (vocab: Record<string, unknown>) => ({ vocab: { id: 'v1', ...vocab } });

/** A trainer row as the repository returns it. Only the fields the exam GET reads are set. */
const trainerRow = (overrides: Record<string, unknown>) => ({
    id: 'trainer-1',
    userId: 'user-1',
    name: 'test',
    mode: TrainerMode.CLASSIC,
    status: 'ACTIVE',
    questionType: QuestionType.TRANSLATION_AUDIO,
    questionAnswers: [{ speaker: 'A', text: 'Muốn tránh mặt không?' }],
    lastExamSubmittedAt: null,
    vocabAssignments: [assignment({ textSource: 'avoid', sourceLanguageCode: 'en', targetLanguageCode: 'vi', textTargets: [{ textTarget: 'tránh mặt' }] })],
    results: [],
    ...overrides,
});

const setup = (row: ReturnType<typeof trainerRow>) => {
    const repository = {
        findByIdWithVocabs: jest.fn().mockResolvedValue(row),
        updateVocabTrainerFields: jest.fn().mockResolvedValue(row),
    };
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
        { getSettings: jest.fn().mockResolvedValue({ direction: 'MIXED' }) } as never,
    );

    return { service };
};

describe('VocabTrainerService.findOneAndExam returns translation-audio extras only for that exam', () => {
    test('translation audio: the exam GET returns sourceWords and dialogueMarks', async () => {
        // Arrange
        const { service } = setup(trainerRow({}));

        // Act
        const result = await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(result.sourceWords).toEqual(['avoid']);
        expect(result.sourceLanguageCode).toBe('en');
        expect(result.targetLanguageCode).toBe('vi');
        expect(result.dialogueMarks).toHaveLength(1);
        expect(result.dialogueMarks?.[0]).toMatchObject({ turnIndex: 0, word: 'tránh mặt' });
    });

    test('translation audio with an unspaced target language: no dialogue marks, source words kept', async () => {
        // Arrange
        const { service } = setup(
            trainerRow({
                vocabAssignments: [assignment({ textSource: 'hello', sourceLanguageCode: 'en', targetLanguageCode: 'zh', textTargets: [{ textTarget: '你好' }] })],
                questionAnswers: [{ speaker: 'A', text: '你好，朋友。' }],
            }),
        );

        // Act
        const result = await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(result.sourceWords).toEqual(['hello']);
        expect(result.dialogueMarks).toEqual([]);
    });

    test('multiple choice: the exam GET returns neither field', async () => {
        // Arrange
        const { service } = setup(
            trainerRow({
                questionType: QuestionType.MULTIPLE_CHOICE,
                questionAnswers: [{ question: 'q1', options: [{ value: 'a' }], answer: 'a' }],
            }),
        );

        // Act
        const result = await service.findOneAndExam('trainer-1', 'user-1');

        // Assert
        expect(result.sourceWords).toBeUndefined();
        expect(result.dialogueMarks).toBeUndefined();
    });
});
