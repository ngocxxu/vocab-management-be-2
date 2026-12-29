import { AiFillInBlankGradingService } from './ai-fill-in-blank-grading.service';

// Stands in for AiTaskRunner: runs the call on the given provider, with no task override.
const runnerFor = (provider: object) => ({
    run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) => {
        const result = await invoke({ provider, options: {}, model: 'test-model' });
        return result;
    },
});

const replyWith = (items: unknown[]): string => JSON.stringify({ items });

// A sentence-length Korean answer: not an exact-match case, so it goes to the AI.
const koreanItem = (userAnswer: string) =>
    ({
        vocab: {
            textSource: 'không muốn tài nguyên bị đầu tư quá đà',
            sourceLanguageCode: 'vi',
            targetLanguageCode: 'ko',
            textTargets: [{ textTarget: '과다하게 투자되는 걸 원하지 않다' }],
        },
        userAnswer,
        systemAnswer: 'không muốn tài nguyên bị đầu tư quá đà',
        questionType: 'textSource',
    }) as never;

// A textTarget question: the learner translates the Korean phrase into Vietnamese.
const textTargetItem = (questionText: string) =>
    ({
        vocab: {
            textSource: 'không muốn tài nguyên bị đầu tư quá đà',
            sourceLanguageCode: 'vi',
            targetLanguageCode: 'ko',
            textTargets: [{ textTarget: '과다하게 투자되는 걸 원하지 않다' }],
        },
        userAnswer: 'không muốn tài nguyên',
        systemAnswer: 'không muốn tài nguyên bị đầu tư quá đà',
        questionType: 'textTarget',
        questionText,
    }) as never;

describe('AiFillInBlankGradingService grade and explanation agree (Thai feedback, #26)', () => {
    let generateContent: jest.Mock;
    let service: AiFillInBlankGradingService;

    beforeEach(() => {
        generateContent = jest.fn();
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const languageNameService = { getLanguageName: jest.fn().mockResolvedValue('Korean') };
        service = new AiFillInBlankGradingService(logger as never, runnerFor({ generateContent }) as never, languageNameService as never, undefined as never);
    });

    test('a STRICT misspelling the code grades INCORRECT does not keep an explanation that praises it', async () => {
        // The model says CORRECT, but a STRICT script never accepts a misspelling, so the code overrides the grade.
        generateContent.mockResolvedValue(replyWith([{ answerIndex: 0, difference: 'misspelling', isCorrect: true, explanation: 'Good job, almost right.' }]));

        const [grade] = await service.evaluateAllFillInBlankAnswers([koreanItem('과두하게 투자하고 싶지 않다')]);

        expect(grade.isCorrect).toBe(false);
        expect(grade.explanation).not.toContain('Good job');
        expect(grade.explanation).toContain('과다하게 투자되는 걸 원하지 않다');
    });
});

describe('AiFillInBlankGradingService grades against the question the learner saw (#67)', () => {
    let generateContent: jest.Mock;
    let service: AiFillInBlankGradingService;

    beforeEach(() => {
        generateContent = jest.fn().mockResolvedValue(replyWith([{ answerIndex: 0, difference: 'none', isCorrect: true, explanation: 'Good.' }]));
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const languageNameService = { getLanguageName: jest.fn().mockResolvedValue('Vietnamese') };
        service = new AiFillInBlankGradingService(logger as never, runnerFor({ generateContent }) as never, languageNameService as never, undefined as never);
    });

    test('a textTarget item is put to the grader as the stored question text, not as the answer phrase', async () => {
        const storedQuestion = 'What is the translation of "과다하게 투자되는 걸 원하지 않다" in vi?';

        await service.evaluateAllFillInBlankAnswers([textTargetItem(storedQuestion)]);

        const prompt = String(generateContent.mock.calls[0][0]);
        expect(prompt).toContain(`Question: ${storedQuestion}`);
        expect(prompt).not.toContain('What is the translation of "không muốn tài nguyên bị đầu tư quá đà"');
    });
});
