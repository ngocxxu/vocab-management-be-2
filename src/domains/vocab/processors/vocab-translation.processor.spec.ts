import type { VocabRepository } from '../repositories/vocab.repository';
import type { AiService } from '@/domains/ai/services/ai.service';
import type { VocabTranslationJobData } from '@/queues/interfaces/job-payloads';
import { captureSentryException } from '@/shared/utils/sentry.util';
import type { Job } from 'bull';
import { VocabTranslationProcessor } from './vocab-translation.processor';

jest.mock('@/shared/utils/sentry.util', () => ({ captureSentryException: jest.fn() }));

const jobData: VocabTranslationJobData = {
    vocabId: 'vocab-1',
    textSource: 'hola',
    sourceLanguageCode: 'es',
    targetLanguageCode: 'en',
    subjectIds: ['subject-1'],
    userId: 'user-1',
    locale: undefined,
};

const translation = {
    textTarget: 'hello',
    grammar: null,
    explanationSource: null,
    explanationTarget: null,
    subjectIds: ['subject-1'],
    vocabExamples: [{ source: 'hola amigo', target: 'hello friend' }],
};

function createJob(): Job<VocabTranslationJobData> {
    return { id: 'job-1', data: jobData } as unknown as Job<VocabTranslationJobData>;
}

describe('VocabTranslationProcessor', () => {
    let aiService: { translateVocab: jest.Mock };
    let vocabRepository: {
        findById: jest.Mock;
        deleteTextTargetById: jest.Mock;
        update: jest.Mock;
        clearListCaches: jest.Mock;
    };
    let logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
    let processor: VocabTranslationProcessor;

    beforeEach(() => {
        jest.clearAllMocks();
        aiService = { translateVocab: jest.fn().mockResolvedValue(translation) };
        vocabRepository = {
            findById: jest.fn().mockResolvedValue({ id: 'vocab-1', textTargets: [] }),
            deleteTextTargetById: jest.fn().mockResolvedValue(undefined),
            update: jest.fn().mockResolvedValue({ id: 'vocab-1' }),
            clearListCaches: jest.fn().mockResolvedValue(undefined),
        };
        logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        processor = new VocabTranslationProcessor(
            aiService as unknown as AiService,
            vocabRepository as unknown as VocabRepository,
            logger as unknown as ConstructorParameters<typeof VocabTranslationProcessor>[2],
        );
    });

    it('saves the translation once and clears list caches after the save', async () => {
        // Act
        await processor.processVocabTranslation(createJob());

        // Assert
        expect(vocabRepository.update).toHaveBeenCalledTimes(1);
        expect(vocabRepository.clearListCaches).toHaveBeenCalledTimes(1);
        expect(vocabRepository.update.mock.invocationCallOrder[0]).toBeLessThan(vocabRepository.clearListCaches.mock.invocationCallOrder[0]);
    });

    it('resolves without rethrowing when the cache clear fails after the translation is saved', async () => {
        // Arrange
        vocabRepository.clearListCaches.mockRejectedValue(new Error('redis unavailable'));

        // Act
        const result = processor.processVocabTranslation(createJob());

        // Assert
        await expect(result).resolves.toBeUndefined();
        expect(vocabRepository.update).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('list cache clear failed'));
        expect(captureSentryException).toHaveBeenCalledTimes(1);
    });

    it('writes nothing and rethrows when the AI translation fails, so a Bull retry is safe', async () => {
        // Arrange
        aiService.translateVocab.mockRejectedValue(new Error('provider timeout'));

        // Act / Assert
        await expect(processor.processVocabTranslation(createJob())).rejects.toThrow('provider timeout');
        expect(vocabRepository.update).not.toHaveBeenCalled();
    });

    it('rethrows when the translation save itself fails, so the job is retried with nothing saved', async () => {
        // Arrange
        vocabRepository.update.mockRejectedValue(new Error('db write failed'));

        // Act / Assert
        await expect(processor.processVocabTranslation(createJob())).rejects.toThrow('db write failed');
        expect(vocabRepository.clearListCaches).not.toHaveBeenCalled();
    });
});
