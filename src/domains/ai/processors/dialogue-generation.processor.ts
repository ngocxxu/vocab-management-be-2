import { QUEUE_CONFIG } from '@/queues/config/queue.config';
import type { DialogueGenerationJobData } from '@/queues/interfaces/job-payloads';
import { LoggerService } from '@/shared';
import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bull';
import { NotificationGateway } from '../../platform/events/gateway/notification.gateway';
import { EReminderType } from '../../reminder/utils';
import { VocabTrainerRepository } from '../../vocab-trainer/repositories';
import { AiJobDispatcherService, type JobRef } from '../services/ai-job-dispatcher.service';
import { AiService } from '../services/ai.service';
import { VocabTrainerJobLockService } from '../services/vocab-trainer-job-lock.service';
import { AiJobCancelledError, classifyAiJobFailure, StaleAiJobError } from '../utils/ai-job.util';

/**
 * Writes the translation-audio dialogue. No withAiCallTimeout here: the provider cuts a hung call at 90s,
 * and Bull cuts the whole job at the queue timeout. A cancel stops the write only, not the one call in flight.
 */
/** True when both lists hold the same words, in any order. */
function isSameWordSet(left: string[], right: string[]): boolean {
    const a = [...new Set(left)].sort();
    const b = [...new Set(right)].sort();
    return a.length === b.length && a.every((word, index) => word === b[index]);
}

@Injectable()
@Processor(EReminderType.DIALOGUE_GENERATION)
export class DialogueGenerationProcessor {
    public constructor(
        private readonly logger: LoggerService,
        private readonly aiService: AiService,
        private readonly vocabTrainerJobLockService: VocabTrainerJobLockService,
        private readonly notificationGateway: NotificationGateway,
        private readonly vocabTrainerRepository: VocabTrainerRepository,
        private readonly dispatcher: AiJobDispatcherService,
    ) {}

    @Process({
        name: 'generate-dialogue',
        concurrency: QUEUE_CONFIG[EReminderType.DIALOGUE_GENERATION].concurrency,
    })
    public async processDialogueGeneration(job: Job<DialogueGenerationJobData>): Promise<object> {
        const { vocabTrainerId, targetLanguageWords, sourceLanguageWords, targetLanguageCode, sourceLanguageCode, userId, lockToken } = job.data;
        const jobId = String(job.id ?? '');
        const scope = { trainerId: vocabTrainerId, jobType: 'audio-dialogue' as const, userId };
        const ref: JobRef = { ...scope, userId, jobId, lockToken };
        this.dispatcher.beginRun(jobId);

        try {
            await this.dispatcher.throwIfCancelled(jobId);
            const ownsLock = await this.vocabTrainerJobLockService.isOwner(scope, jobId, lockToken);
            if (!ownsLock) {
                this.logger.warn(`Skipping stale dialogue generation job ${jobId} for user ${userId}`);
                throw new StaleAiJobError(jobId, userId);
            }

            await this.vocabTrainerJobLockService.refreshLock(scope, lockToken, job.attemptsMade);
            this.logger.info(`Processing dialogue generation job ${job.id} for user ${userId}`);

            this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'generating');

            const { dialogue } = await this.aiService.generateDialogueForVocabs(targetLanguageWords, sourceLanguageWords, targetLanguageCode, sourceLanguageCode, userId);

            // Under the trainer lock. The save is refused when the trainer's words changed while the LLM call ran: this dialogue
            // is for the old words, and grading would mix it with the new ones. A cancel is checked inside the same lock.
            await this.dispatcher.runGuardedWrite(jobId, vocabTrainerId, async (tx) => {
                const current = await this.vocabTrainerRepository.findAssignedWordsInTx(tx, vocabTrainerId);
                if (!current || !isSameWordSet(current.sourceWords, sourceLanguageWords) || !isSameWordSet(current.targetWords, targetLanguageWords)) {
                    throw new StaleAiJobError(jobId, userId);
                }
                return this.vocabTrainerRepository.updateVocabTrainerFields(vocabTrainerId, { questionAnswers: dialogue, questionsGeneratedAt: new Date() }, tx);
            });

            // Also stored by Bull as the job's return value, which the job-status endpoint serves. Keyed `questions` like every
            // exam job: the exam page reads that key, and it never settles on `dialogue`.
            const completed = { questions: dialogue };
            this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'completed', completed);
            await this.dispatcher.finishJob(ref);

            this.logger.info(`Dialogue generation job ${job.id} completed successfully`);
            return completed;
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.logger.error(`Dialogue generation job ${job.id} failed: ${errorMessage}`);

            const { permanent, finalAttempt } = classifyAiJobFailure(job, error);
            if (finalAttempt) {
                // A cancel is not a failure to show: the user already saw the row go back to idle.
                if (!(error instanceof AiJobCancelledError)) {
                    this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'failed', { error: errorMessage });
                }
                // Marked before finishJob: once the lock is free, a new submit clears the mark. A stale job lost the lock to a newer job,
                // which owns the row now, so it does not mark.
                if (!(error instanceof AiJobCancelledError) && !(error instanceof StaleAiJobError)) {
                    await this.dispatcher.markGenerationFailed(vocabTrainerId);
                }
                await this.dispatcher.finishJob(ref);
            } else {
                this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'generating');
            }
            if (permanent) {
                await job.discard();
            }

            throw error;
        } finally {
            this.dispatcher.endRun(jobId);
        }
    }
}
