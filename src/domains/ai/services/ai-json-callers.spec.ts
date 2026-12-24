import { AiTranslationEvaluationService } from './ai-translation-evaluation.service';
import { AiService } from './ai.service';

// Stands in for AiTaskRunner: runs the call on the given provider, with no task override.
const runnerFor = (provider: object) => ({
    run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) => {
        const result = await invoke({ provider, options: {}, model: 'test-model' });
        return result;
    },
});

describe('AI callers ask the provider for JSON mode', () => {
    const languageNameService = { getLanguageName: jest.fn().mockResolvedValue('Vietnamese') };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

    it('translation evaluation sends json: true', async () => {
        // Arrange
        const reply = { scores: { accuracy: 8, fluency: 7, register: 9, completeness: 8 }, errors: [], missingIdeas: [], correctedTranslation: 'x', advice: [] };
        const generateContent = jest.fn().mockResolvedValue(JSON.stringify(reply));
        const service = new AiTranslationEvaluationService(runnerFor({ generateContent }) as never, languageNameService as never, logger as never);

        // Act
        await service.evaluateTranslation({
            targetDialogue: [{ speaker: 'A', text: 'hi' }],
            transcript: 'chào',
            sourceLanguageCode: 'vi',
            targetLanguageCode: 'en',
            sourceWords: ['chào'],
        });

        // Assert
        expect(generateContent).toHaveBeenCalledWith(expect.any(String), undefined, { json: true });
    });

    it('dialogue generation sends json: true', async () => {
        // Arrange
        const generateContent = jest.fn().mockResolvedValue(JSON.stringify({ dialogue: [] }));
        const unused = {} as never;
        const service = new AiService(
            runnerFor({ generateContent }) as never,
            unused,
            unused,
            unused,
            unused,
            unused,
            unused,
            unused,
            languageNameService as never,
            logger as never,
        );

        // Act
        await service.generateDialogueForVocabs(['xin chào'], ['hello'], 'vi', 'en');

        // Assert
        expect(generateContent).toHaveBeenCalledWith(expect.any(String), undefined, { json: true });
    });
});
