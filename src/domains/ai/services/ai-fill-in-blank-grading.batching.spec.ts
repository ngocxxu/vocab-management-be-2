import { VOCAB_TRAINER_AI_CONFIG } from '../constants/vocab-trainer-job.constants';
import { AiCallTimeoutError } from '../utils/ai-job.util';
import { AiFillInBlankGradingService } from './ai-fill-in-blank-grading.service';

const AI_CALL_TIMEOUT_MS = VOCAB_TRAINER_AI_CONFIG.AI_CALL_TIMEOUT_SECONDS * 1000;
const GRADING_BATCH_SIZE = 10;

// Non-Latin sentence answers: they skip the code-only checks and always go to the AI.
const answerItem = (userAnswer: string) => ({
    vocab: {
        textSource: 'không muốn tài nguyên bị đầu tư quá đà',
        sourceLanguageCode: 'vi',
        targetLanguageCode: 'ko',
        textTargets: [{ textTarget: '과다하게 투자되는 걸 원하지 않다' }],
    } as never,
    userAnswer,
    systemAnswer: 'không muốn tài nguyên bị đầu tư quá đà',
    questionType: 'textSource' as const,
});

/** Reads every numbered item in the prompt and grades it, echoing its student answer as the explanation. */
const echoItems = (prompt: string): Array<{ answerIndex: number; difference: string; isCorrect: boolean; explanation?: string }> =>
    prompt
        .split('\n')
        .filter((line) => /^\d+\. Source language/.test(line))
        .map((line, answerIndex) => ({
            answerIndex,
            difference: 'none',
            isCorrect: true,
            explanation: /<student_answer>([\s\S]*?)<\/student_answer>/.exec(line)?.[1],
        }));

describe('AiFillInBlankGradingService batching', () => {
    let generateContent: jest.Mock;
    let service: AiFillInBlankGradingService;
    // When true, the reply for the batch that starts with answer 10 leaves out its last item.
    let dropLastOfSecondBatch = false;

    beforeEach(() => {
        dropLastOfSecondBatch = false;
        generateContent = jest.fn(async (prompt: string) => {
            const items = echoItems(prompt);
            const drop = dropLastOfSecondBatch && prompt.includes('<student_answer>답 10</student_answer>');
            return Promise.resolve(JSON.stringify({ items: drop ? items.slice(0, -1) : items }));
        });
        const aiTaskRunner = {
            run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) =>
                invoke({ provider: { generateContent }, options: {}, model: 'test-model' }),
        };
        const languageNameService = { getLanguageName: jest.fn().mockResolvedValue('Korean') };
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) };

        service = new AiFillInBlankGradingService(logger as never, aiTaskRunner as never, languageNameService as never, redis as never);
    });

    it('sends 25 answers in 3 batch calls and returns every grade in the original order', async () => {
        // Arrange
        const answers = Array.from({ length: 25 }, (_, index) => answerItem(`답 ${index}`));

        // Act
        const grades = await service.evaluateAllFillInBlankAnswers(answers, undefined, 'en', undefined, { jobKey: 'trainer-1:job-1' });

        // Assert
        expect(generateContent).toHaveBeenCalledTimes(Math.ceil(25 / GRADING_BATCH_SIZE));
        expect(grades.map((grade) => grade.explanation)).toEqual(answers.map((_, index) => `답 ${index}`));
    });

    it('numbers the items from 0 again in every batch, so each reply maps back to its own batch', async () => {
        // Arrange
        const answers = Array.from({ length: 12 }, (_, index) => answerItem(`답 ${index}`));

        // Act
        await service.evaluateAllFillInBlankAnswers(answers);

        // Assert
        const secondBatchPrompt = String(generateContent.mock.calls[1][0]);
        expect(secondBatchPrompt).toContain('0. Source language');
        expect(secondBatchPrompt).toContain('<student_answer>답 10</student_answer>');
        expect(secondBatchPrompt).not.toContain('10. Source language');
    });

    it('fails the attempt with a retryable error when one batch leaves an answer without a result', async () => {
        // Arrange: the second batch reply drops its last item
        dropLastOfSecondBatch = true;
        const answers = Array.from({ length: 12 }, (_, index) => answerItem(`답 ${index}`));

        // Act & Assert
        await expect(service.evaluateAllFillInBlankAnswers(answers)).rejects.toHaveProperty('name', 'AiIncompleteResponseError');
    });

    it('cuts a hanging batch call at the AI call timeout', async () => {
        // Arrange
        jest.useFakeTimers();
        generateContent.mockReturnValue(new Promise<string>(() => undefined));

        try {
            const outcome = service.evaluateAllFillInBlankAnswers([answerItem('답 0')]).then(
                () => undefined,
                (error: unknown) => error,
            );

            // Act
            await jest.advanceTimersByTimeAsync(AI_CALL_TIMEOUT_MS + 1);

            // Assert
            expect(await outcome).toBeInstanceOf(AiCallTimeoutError);
        } finally {
            jest.useRealTimers();
        }
    });
});
