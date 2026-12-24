import type { Job } from 'bull';
import { StaleAiJobError } from '../utils/ai-job.util';
import { DialogueGenerationProcessor } from './dialogue-generation.processor';

const dialogue = [
    { speaker: 'A', text: 'Hello' },
    { speaker: 'B', text: 'Hi' },
];

const jobData = {
    vocabTrainerId: 'trainer-1',
    targetLanguageWords: ['xin chào'],
    sourceLanguageWords: ['hello'],
    targetLanguageCode: 'vi',
    sourceLanguageCode: 'en',
    userId: 'user-1',
    lockToken: 'lock-1',
    jobId: 'job-1',
    jobType: 'audio-dialogue' as const,
    queueName: 'dialogue-generation' as const,
};

function createJob(): Job<typeof jobData> {
    return { id: 'job-1', data: jobData, attemptsMade: 0, opts: { attempts: 3 }, timestamp: Date.now(), discard: jest.fn() } as unknown as Job<typeof jobData>;
}

describe('DialogueGenerationProcessor', () => {
    function createProcessor(ownsLock: boolean) {
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const aiService = { generateDialogueForVocabs: jest.fn().mockResolvedValue({ dialogue }) };
        const lock = {
            isOwner: jest.fn().mockResolvedValue(ownsLock),
            refreshLock: jest.fn().mockResolvedValue(undefined),
            releaseIfOwned: jest.fn().mockResolvedValue(undefined),
        };
        const gateway = { emitDialogueGenerationProgress: jest.fn() };
        const repository = { updateVocabTrainerFields: jest.fn().mockResolvedValue(undefined) };

        const processor = new DialogueGenerationProcessor(logger as never, aiService as never, lock as never, gateway as never, repository as never);
        return { processor, aiService, lock, gateway, repository };
    }

    it('writes the generated dialogue to the trainer and releases the lock', async () => {
        // Arrange
        const { processor, aiService, lock, gateway, repository } = createProcessor(true);

        // Act
        const result = await processor.processDialogueGeneration(createJob());

        // Assert
        expect(aiService.generateDialogueForVocabs).toHaveBeenCalledWith(['xin chào'], ['hello'], 'vi', 'en', 'user-1');
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledWith('trainer-1', { questionAnswers: dialogue });
        expect(gateway.emitDialogueGenerationProgress).toHaveBeenLastCalledWith('user-1', 'job-1', 'completed', { dialogue });
        expect(lock.releaseIfOwned).toHaveBeenCalledWith('user-1', 'lock-1');
        expect(result).toEqual({ dialogue });
    });

    it('skips the AI call when the job no longer owns the user lock', async () => {
        // Arrange
        const { processor, aiService, repository } = createProcessor(false);

        // Act & Assert
        await expect(processor.processDialogueGeneration(createJob())).rejects.toBeInstanceOf(StaleAiJobError);
        expect(aiService.generateDialogueForVocabs).not.toHaveBeenCalled();
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });
});
