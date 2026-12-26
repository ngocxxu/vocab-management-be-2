import { AiFillInBlankGradingService } from './ai-fill-in-blank-grading.service';

// Stands in for AiTaskRunner: runs the call on the given provider, with no task override.
const runnerFor = (provider: object) => ({
    run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) => {
        const result = await invoke({ provider, options: {}, model: 'test-model' });
        return result;
    },
});

describe('AiFillInBlankGradingService exact match (th/ko)', () => {
    const generateContent = jest.fn();
    const aiTaskRunner = runnerFor({ generateContent });
    const languageNameService = { getLanguageName: jest.fn().mockResolvedValue('Thai') };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

    let service: AiFillInBlankGradingService;

    beforeEach(() => {
        jest.clearAllMocks();
        service = new AiFillInBlankGradingService(logger as never, aiTaskRunner as never, languageNameService as never, undefined as never);
    });

    const thaiVocab = (textTarget: string) => ({
        textSource: 'bốn',
        sourceLanguageCode: 'vi',
        targetLanguageCode: 'th',
        textTargets: [{ textTarget }],
    });

    it('marks a one-word Thai answer with a wrong character as incorrect without calling the AI', async () => {
        // Arrange
        const evaluations = [{ vocab: thaiVocab('ตัวเลข') as never, userAnswer: 'ตัวเลก', systemAnswer: 'bốn', questionType: 'textSource' as const }];

        // Act
        const results = await service.evaluateAllFillInBlankAnswers(evaluations);

        // Assert
        expect(results).toEqual([{ isCorrect: false }]);
        expect(generateContent).not.toHaveBeenCalled();
    });

    it('marks the exact one-word Thai answer as correct without calling the AI', async () => {
        // Arrange
        const evaluations = [{ vocab: thaiVocab('ตัวเลข') as never, userAnswer: 'ตัวเลข', systemAnswer: 'bốn', questionType: 'textSource' as const }];

        // Act
        const results = await service.evaluateAllFillInBlankAnswers(evaluations);

        // Assert
        expect(results).toEqual([{ isCorrect: true, explanation: 'Correct.' }]);
        expect(generateContent).not.toHaveBeenCalled();
    });
});
