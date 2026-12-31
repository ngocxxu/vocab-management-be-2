import { AiFillInBlankChoiceService } from './ai-fill-in-blank-choice.service';
import { AiMultipleChoiceService } from './ai-multiple-choice.service';

/** Two words, one per language pair, so the direction can be read from the question each one gets. */
const vocabList = [
    { textSource: 'ghế', sourceLanguageCode: 'vi', targetLanguageCode: 'en', textTargets: [{ textTarget: 'chair' }] },
    { textSource: 'bàn', sourceLanguageCode: 'vi', targetLanguageCode: 'en', textTargets: [{ textTarget: 'table' }] },
] as never;

/** The AI echoes a type that is always the opposite of what the code asked, so the stored type must come from the code. */
const multipleChoiceReply = JSON.stringify({
    items: [0, 1].map((vocabIndex) => ({
        vocabIndex,
        type: 'textSource',
        content: 'question',
        correctAnswer: 'chair',
        options: [
            { label: 'chair', value: 'chair' },
            { label: 'lamp', value: 'lamp' },
        ],
    })),
});

const clozeReply = JSON.stringify({
    items: [0, 1].map((vocabIndex) => ({
        vocabIndex,
        content: 'Please sit on the ___.',
        correctAnswer: 'chair',
        options: [
            { label: 'chair', value: 'chair' },
            { label: 'lamp', value: 'lamp' },
        ],
    })),
});

const emptyRedis = () => ({
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    client: { scan: jest.fn().mockResolvedValue(['0', []]), del: jest.fn().mockResolvedValue(0) },
});

function buildDependencies(reply: string) {
    const generateContent = jest.fn().mockResolvedValue(reply);
    const aiTaskRunner = {
        run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) =>
            invoke({ provider: { generateContent }, options: {}, model: 'test-model' }),
    };
    const languageNameService = {
        getLanguageName: jest.fn(async (code: string) => {
            await Promise.resolve();
            return code === 'vi' ? 'Vietnamese' : 'English';
        }),
    };
    const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };

    return { generateContent, aiTaskRunner, languageNameService, logger, redis: emptyRedis() };
}

describe('AiMultipleChoiceService direction', () => {
    test('SOURCE_TO_TARGET: every stored question is textTarget, and the prompt asks for source-asking questions only', async () => {
        // Arrange
        const deps = buildDependencies(multipleChoiceReply);
        const service = new AiMultipleChoiceService(deps.aiTaskRunner as never, deps.languageNameService as never, deps.logger as never, deps.redis as never);

        // Act
        const questions = await service.generateMultipleChoiceQuestions(vocabList, undefined, {}, 'SOURCE_TO_TARGET');

        // Assert
        expect(questions.map((question) => question.type)).toEqual(['textTarget', 'textTarget']);
        const prompt = deps.generateContent.mock.calls[0][0] as string;
        expect(prompt).toContain('"questionType":"textTarget"');
        expect(prompt).not.toContain('"questionType":"textSource"');
    });

    test('TARGET_TO_SOURCE: every stored question is textSource', async () => {
        // Arrange
        const deps = buildDependencies(multipleChoiceReply);
        const service = new AiMultipleChoiceService(deps.aiTaskRunner as never, deps.languageNameService as never, deps.logger as never, deps.redis as never);

        // Act
        const questions = await service.generateMultipleChoiceQuestions(vocabList, undefined, {}, 'TARGET_TO_SOURCE');

        // Assert
        expect(questions.map((question) => question.type)).toEqual(['textSource', 'textSource']);
    });

    test('MIXED: the set has both kinds of question', async () => {
        // Arrange
        const deps = buildDependencies(multipleChoiceReply);
        const service = new AiMultipleChoiceService(deps.aiTaskRunner as never, deps.languageNameService as never, deps.logger as never, deps.redis as never);

        // Act
        const questions = await service.generateMultipleChoiceQuestions(vocabList, undefined, {}, 'MIXED');

        // Assert
        expect(new Set(questions.map((question) => question.type))).toEqual(new Set(['textSource', 'textTarget']));
    });
});

describe('AiFillInBlankChoiceService direction', () => {
    test('SOURCE_TO_TARGET: the sentence is in the source language and the stored type is textSource', async () => {
        // Arrange
        const deps = buildDependencies(clozeReply);
        const service = new AiFillInBlankChoiceService(deps.aiTaskRunner as never, deps.languageNameService as never, deps.logger as never, deps.redis as never);

        // Act
        const questions = await service.generateFillInBlankChoiceQuestions(vocabList, undefined, {}, 'SOURCE_TO_TARGET');

        // Assert
        expect(questions.map((question) => question.type)).toEqual(['textSource', 'textSource']);
        expect(deps.languageNameService.getLanguageName).toHaveBeenCalledWith('vi');
    });

    test('TARGET_TO_SOURCE: the sentence is in the target language and the stored type is textTarget', async () => {
        // Arrange
        const deps = buildDependencies(clozeReply);
        const service = new AiFillInBlankChoiceService(deps.aiTaskRunner as never, deps.languageNameService as never, deps.logger as never, deps.redis as never);

        // Act
        const questions = await service.generateFillInBlankChoiceQuestions(vocabList, undefined, {}, 'TARGET_TO_SOURCE');

        // Assert
        expect(questions.map((question) => question.type)).toEqual(['textTarget', 'textTarget']);
        expect(deps.languageNameService.getLanguageName).toHaveBeenCalledWith('en');
        const prompt = deps.generateContent.mock.calls[0][0] as string;
        expect(prompt).toContain('"correctAnswer":"chair"');
    });
});
