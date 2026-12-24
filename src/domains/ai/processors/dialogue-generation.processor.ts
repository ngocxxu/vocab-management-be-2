import { QUEUE_CONFIG } from '@/queues/config/queue.config';
import type { DialogueGenerationJobData } from '@/queues/interfaces/job-payloads';
import { LoggerService } from '@/shared';
import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bull';
import { NotificationGateway } from '../../platform/events/gateway/notification.gateway';
import { EReminderType } from '../../reminder/utils';
import { VocabTrainerRepository } from '../../vocab-trainer/repositories';
import { AiService } from '../services/ai.service';
import { VocabTrainerJobLockService } from '../services/vocab-trainer-job-lock.service';
import { classifyAiJobFailure, StaleAiJobError } from '../utils/ai-job.util';

/**
 * Writes the translation-audio dialogue. No withAiCallTimeout here: the provider cuts a hung call at 90s,
 * and Bull cuts the whole job at the queue timeout.
 */
@Injectable()
@Processor(EReminderType.DIALOGUE_GENERATION)
export class DialogueGenerationProcessor {
    public constructor(
        private readonly logger: LoggerService,
        private readonly aiService: AiService,
        private readonly vocabTrainerJobLockService: VocabTrainerJobLockService,
        private readonly notificationGateway: NotificationGateway,
        private readonly vocabTrainerRepository: VocabTrainerRepository,
    ) {}

    @Process({
        name: 'generate-dialogue',
        concurrency: QUEUE_CONFIG[EReminderType.DIALOGUE_GENERATION].concurrency,
    })
    public async processDialogueGeneration(job: Job<DialogueGenerationJobData>): Promise<object> {
        const { vocabTrainerId, targetLanguageWords, sourceLanguageWords, targetLanguageCode, sourceLanguageCode, userId, lockToken } = job.data;
        const jobId = String(job.id ?? '');

        try {
            const ownsLock = await this.vocabTrainerJobLockService.isOwner(userId, jobId, lockToken);
            if (!ownsLock) {
                this.logger.warn(`Skipping stale dialogue generation job ${jobId} for user ${userId}`);
                throw new StaleAiJobError(jobId, userId);
            }

            await this.vocabTrainerJobLockService.refreshLock(userId, lockToken, job.attemptsMade);
            this.logger.info(`Processing dialogue generation job ${job.id} for user ${userId}`);

            this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'generating');

            const { dialogue } = await this.aiService.generateDialogueForVocabs(targetLanguageWords, sourceLanguageWords, targetLanguageCode, sourceLanguageCode, userId);

            await this.vocabTrainerRepository.updateVocabTrainerFields(vocabTrainerId, { questionAnswers: dialogue });

            // Also stored by Bull as the job's return value, which the job-status endpoint serves.
            const completed = { dialogue };
            this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'completed', completed);
            await this.vocabTrainerJobLockService.releaseIfOwned(userId, lockToken);

            this.logger.info(`Dialogue generation job ${job.id} completed successfully`);
            return completed;
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.logger.error(`Dialogue generation job ${job.id} failed: ${errorMessage}`);

            const { permanent, finalAttempt } = classifyAiJobFailure(job, error);
            if (finalAttempt) {
                this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'failed', { error: errorMessage });
                await this.vocabTrainerJobLockService.releaseIfOwned(userId, lockToken);
            } else {
                this.notificationGateway.emitDialogueGenerationProgress(userId, jobId, 'generating');
            }
            if (permanent) {
                await job.discard();
            }

            throw error;
        }
    }
}
