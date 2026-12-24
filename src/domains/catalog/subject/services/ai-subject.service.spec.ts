import type { LoggerService } from '@/shared/services/logger.service';
import { AiSubjectService } from './ai-subject.service';

// Stands in for AiTaskRunner: runs the call on the given provider, with no task override.
const runnerFor = (provider: object) => ({
    run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) => {
        const result = await invoke({ provider, options: {}, model: 'test-model' });
        return result;
    },
});

describe('AiSubjectService', () => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as LoggerService;

    const build = (reply: string) => {
        const generateContent = jest.fn().mockResolvedValue(reply);
        return { service: new AiSubjectService(runnerFor({ generateContent }) as never, logger), generateContent };
    };

    it('asks the provider for JSON mode and returns the suggested subjects', async () => {
        // Arrange
        const { service, generateContent } = build('{"items":["Animals","Food","Home","Travel","Work"]}');

        // Act
        const subjects = await service.suggestSubjects('cat', 'en');

        // Assert
        expect(generateContent).toHaveBeenCalledWith(expect.any(String), undefined, { json: true });
        expect(subjects).toHaveLength(5);
    });

    it('accepts a bare array reply', async () => {
        // Arrange
        const { service } = build('["Animals","Food"]');

        // Act & Assert
        await expect(service.suggestSubjects('cat', 'en')).resolves.toHaveLength(2);
    });

    it('returns no subjects when the reply has no list', async () => {
        // Arrange
        const { service } = build('{"result":"x"}');

        // Act & Assert
        await expect(service.suggestSubjects('cat', 'en')).resolves.toEqual([]);
    });
});
