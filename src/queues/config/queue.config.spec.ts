import { AI_BULL_CONCURRENCY } from '@/domains/ai/constants/ai-dispatch.constant';
import { VOCAB_TRAINER_AI_CONFIG } from '@/domains/ai/constants/vocab-trainer-job.constants';
import { EReminderType } from '@/domains/reminder/utils';
import { QUEUE_CONFIG } from './queue.config';

describe('AI queue concurrency (B6)', () => {
    const aiQueues = [
        EReminderType.AUDIO_EVALUATION,
        EReminderType.MULTIPLE_CHOICE_GENERATION,
        EReminderType.DIALOGUE_GENERATION,
        EReminderType.FILL_IN_BLANK_CHOICE_GENERATION,
        EReminderType.FILL_IN_BLANK_EVALUATION,
    ];

    it.each(aiQueues)('lets Bull hold up to the largest allowed maxRunning on %s', (queue) => {
        // Act & Assert
        expect(QUEUE_CONFIG[queue].concurrency).toBe(AI_BULL_CONCURRENCY);
    });

    it('is at least the largest allowed ai.jobs.maxRunning (20)', () => {
        // Act & Assert
        expect(AI_BULL_CONCURRENCY).toBeGreaterThanOrEqual(20);
    });
});

describe('fill-in-blank evaluation queue config (#18)', () => {
    const options = QUEUE_CONFIG[EReminderType.FILL_IN_BLANK_EVALUATION].defaultJobOptions;

    it('has no job-wide timeout, because each grading batch call has its own AI call timeout', () => {
        // Act & Assert
        expect(options.timeout).toBeUndefined();
    });

    it('keeps the attempt count that the retry path relies on', () => {
        // Act & Assert
        expect(options.attempts).toBe(VOCAB_TRAINER_AI_CONFIG.MAX_RETRY_ATTEMPTS);
    });
});
