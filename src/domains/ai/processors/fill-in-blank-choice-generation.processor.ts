import { QUEUE_CONFIG } from '@/queues/config/queue.config';
import type { FillInBlankChoiceGenerationJobData } from '@/queues/interfaces/job-payloads';
import { LoggerService } from '@/shared';
import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bull';
import { NotificationGateway } from '../../platform/events/gateway/notification.gateway';
import { EReminderType } from '../../reminder/utils';
import { VocabTrainerRepository } from '../../vocab-trainer/repositories';
import { shuffleArray } from '../../vocab-trainer/utils';
import { AiJobDispatcherService, type JobRef } from '../services/ai-job-dispatcher.service';
import { AiService } from '../services/ai.service';
import { VocabTrainerJobLockService } from '../services/vocab-trainer-job-lock.service';
import { wordSetFingerprint } from '../utils/ai-batch.util';
import { AiJobCancelledError, classifyAiJobFailure, StaleAiJobError } from '../utils/ai-job.util';

@Injectable()
@Processor(EReminderType.FILL_IN_BLANK_CHOICE_GENERATION)
export class FillInBlankChoiceGenerationProcessor {
    public constructor(
        private readonly logger: LoggerService,
        private readonly aiService: AiService,
        private readonly vocabTrainerJobLockService: VocabTrainerJobLockService,
        private readonly notificationGateway: NotificationGateway,
        private readonly vocabTrainerRepository: VocabTrainerRepository,
        private readonly dispatcher: AiJobDispatcherService,
    ) {}

    @Process({
        name: 'generate-fill-in-blank-choice',
        concurrency: QUEUE_CONFIG[EReminderType.FILL_IN_BLANK_CHOICE_GENERATION].concurrency,
    })
    public async processFillInBlankChoiceGeneration(job: Job<FillInBlankChoiceGenerationJobData>): Promise<object> {
        const { vocabTrainerId, vocabList, userId, lockToken, direction = 'MIXED' } = job.data;
        const jobId = String(job.id ?? '');
        const scope = { trainerId: vocabTrainerId, jobType: 'fill-in-blank-choice' as const };
        const ref: JobRef = { ...scope, userId, jobId, lockToken };
        const signal = this.dispatcher.beginRun(jobId);

        try {
            await this.dispatcher.throwIfCancelled(jobId);
            const ownsLock = await this.vocabTrainerJobLockService.isOwner(scope, jobId, lockToken);
            if (!ownsLock) {
                this.logger.warn(`Skipping stale fill-in-blank choice generation job ${jobId} for user ${userId}`);
                throw new StaleAiJobError(jobId, userId);
            }

            await this.vocabTrainerJobLockService.refreshLock(scope, lockToken, job.attemptsMade);
            this.logger.info(`Processing fill-in-blank choice generation job ${job.id} for user ${userId}`);

            this.notificationGateway.emitFillInBlankChoiceGenerationProgress(userId, jobId, 'generating');

            // No job-wide timeout: each batch has its own timeout inside the service. Each finished batch renews the lock and stores progress.
            const questions = await this.aiService.generateFillInBlankChoiceQuestions(
                vocabList,
                userId,
                {
                    // Keyed by trainer, direction and word set: a run after a failure reuses the finished batches, but not after a word change or a new direction.
                    jobKey: `${vocabTrainerId}:${direction}:${wordSetFingerprint(vocabList)}`,
                    signal,
                    isCancelled: async () => this.dispatcher.isCancelled(jobId),
                    onBatchDone: async (progress) => {
                        await this.vocabTrainerJobLockService.refreshLock(scope, lockToken, job.attemptsMade, progress);
                    },
                },
                direction,
            );

            // #67: shuffled once, here. The order saved is the order the learner sees and the submit pairs against.
            const orderedQuestions = shuffleArray(questions);

            // Under the trainer lock, and the cancel check runs inside it: a cancel cannot land between the check and the save.
            await this.dispatcher.runGuardedWrite(jobId, vocabTrainerId, async (tx) =>
                this.vocabTrainerRepository.updateVocabTrainerFields(
                    vocabTrainerId,
                    {
                        questionsGeneratedAt: new Date(),
                        questionAnswers: orderedQuestions.map((question) => ({
                            correctAnswer: question.correctAnswer,
                            type: question.type,
                            content: question.content,
                            options: question.options.map((option) => ({
                                label: option.label,
                                value: option.value,
                            })),
                        })),
                    },
                    tx,
                ),
            );

            // Also stored by Bull as the job's return value, which the job-status endpoint serves.
            const completed = { questions: orderedQuestions };
            this.notificationGateway.emitFillInBlankChoiceGenerationProgress(userId, jobId, 'completed', completed);
            await this.dispatcher.finishJob(ref);

            this.logger.info(`Fill-in-blank choice generation job ${job.id} completed successfully`);
            return completed;
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.logger.error(`Fill-in-blank choice generation job ${job.id} failed: ${errorMessage}`);

            const { permanent, finalAttempt } = classifyAiJobFailure(job, error);
            if (finalAttempt) {
                // A cancel is not a failure to show: the user already saw the row go back to idle.
                if (!(error instanceof AiJobCancelledError)) {
                    this.notificationGateway.emitFillInBlankChoiceGenerationProgress(userId, jobId, 'failed', { error: errorMessage });
                }
                // Marked before finishJob: once the lock is free, a new submit clears the mark. A stale job lost the lock to a newer job,
                // which owns the row now, so it does not mark.
                if (!(error instanceof AiJobCancelledError) && !(error instanceof StaleAiJobError)) {
                    await this.dispatcher.markGenerationFailed(vocabTrainerId);
                }
                await this.dispatcher.finishJob(ref);
            } else {
                this.notificationGateway.emitFillInBlankChoiceGenerationProgress(userId, jobId, 'generating');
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
