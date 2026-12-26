import type { Job } from 'bull';
import { lockReleasingDispatcher } from '../testing/ai-dispatcher-test-kit';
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

function createJob(attemptsMade = 0): Job<typeof jobData> {
    return { id: 'job-1', data: jobData, attemptsMade, opts: { attempts: 3 }, timestamp: Date.now(), discard: jest.fn() } as unknown as Job<typeof jobData>;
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
        // The trainer still has the words the dialogue was built from, unless a test changes them.
        const repository = {
            updateVocabTrainerFields: jest.fn().mockResolvedValue(undefined),
            findAssignedWordsInTx: jest.fn().mockResolvedValue({ sourceWords: ['hello'], targetWords: ['xin chào'] }),
        };

        const dispatcher = Object.assign(lockReleasingDispatcher(lock), { markGenerationFailed: jest.fn().mockResolvedValue(undefined) });
        const processor = new DialogueGenerationProcessor(logger as never, aiService as never, lock as never, gateway as never, repository as never, dispatcher);
        return { processor, aiService, lock, gateway, repository, dispatcher };
    }

    it('writes the generated dialogue to the trainer and releases the lock', async () => {
        // Arrange
        const { processor, aiService, lock, gateway, repository } = createProcessor(true);

        // Act
        const result = await processor.processDialogueGeneration(createJob());

        // Assert
        expect(aiService.generateDialogueForVocabs).toHaveBeenCalledWith(['xin chào'], ['hello'], 'vi', 'en', 'user-1');
        expect(repository.updateVocabTrainerFields).toHaveBeenCalledWith('trainer-1', { questionAnswers: dialogue, questionsGeneratedAt: expect.any(Date) }, expect.anything());
        expect(gateway.emitDialogueGenerationProgress).toHaveBeenLastCalledWith('user-1', 'job-1', 'completed', { questions: dialogue });
        expect(lock.releaseIfOwned).toHaveBeenCalledWith({ trainerId: 'trainer-1', jobType: 'audio-dialogue' }, 'lock-1');
        expect(result).toEqual({ questions: dialogue });
    });

    it('does not save a dialogue built from words the trainer no longer has', async () => {
        // Arrange
        const { processor, repository } = createProcessor(true);
        repository.findAssignedWordsInTx.mockResolvedValue({ sourceWords: ['hello', 'goodbye'], targetWords: ['xin chào', 'tạm biệt'] });

        // Act and Assert
        await expect(processor.processDialogueGeneration(createJob())).rejects.toBeInstanceOf(StaleAiJobError);
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
    });

    it('skips the AI call when the job no longer owns the user lock', async () => {
        // Arrange
        const { processor, aiService, repository, dispatcher } = createProcessor(false);

        // Act & Assert
        await expect(processor.processDialogueGeneration(createJob())).rejects.toBeInstanceOf(StaleAiJobError);
        expect(aiService.generateDialogueForVocabs).not.toHaveBeenCalled();
        expect(repository.updateVocabTrainerFields).not.toHaveBeenCalled();
        expect(dispatcher.markGenerationFailed).not.toHaveBeenCalled();
    });

    it('marks the generation as failed for good, before it releases the lock', async () => {
        // Arrange
        const { processor, aiService, lock, dispatcher } = createProcessor(true);
        aiService.generateDialogueForVocabs.mockRejectedValueOnce(new Error('provider down'));

        // Act & Assert
        await expect(processor.processDialogueGeneration(createJob(2))).rejects.toThrow('provider down');
        expect(dispatcher.markGenerationFailed).toHaveBeenCalledWith('trainer-1');
        expect(dispatcher.markGenerationFailed.mock.invocationCallOrder[0]).toBeLessThan(lock.releaseIfOwned.mock.invocationCallOrder[0]);
    });

    it('does not mark a failure that a retry can still fix', async () => {
        // Arrange
        const { processor, aiService, dispatcher } = createProcessor(true);
        aiService.generateDialogueForVocabs.mockRejectedValueOnce(new Error('timeout'));

        // Act & Assert
        await expect(processor.processDialogueGeneration(createJob(0))).rejects.toThrow('timeout');
        expect(dispatcher.markGenerationFailed).not.toHaveBeenCalled();
    });
});
