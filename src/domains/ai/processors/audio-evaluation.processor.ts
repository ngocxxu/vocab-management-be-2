import { QUEUE_CONFIG } from '@/queues/config/queue.config';
import type { AudioEvaluationJobData } from '@/queues/interfaces/job-payloads';
import { LoggerService } from '@/shared';
import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { TrainerStatus } from '@prisma/client';
import type { Job } from 'bull';
import { UserRepository } from '../../identity/user/repositories';
import { NotificationGateway } from '../../platform/events/gateway/notification.gateway';
import { EReminderType } from '../../reminder/utils';
import { VocabTrainerRepository } from '../../vocab-trainer/repositories';
import { AttemptOutcome, VocabTrainerAttemptService } from '../../vocab-trainer/services/vocab-trainer-attempt.service';
import { EQuestionType } from '../../vocab-trainer/utils';
import { isAttemptApplied, isSupersededAttempt } from '../../vocab-trainer/utils/pass-rules.util';
import { VOCAB_TRAINER_AI_CONFIG } from '../constants/vocab-trainer-job.constants';
import { AiJobDispatcherService, type JobRef } from '../services/ai-job-dispatcher.service';
import { AiService } from '../services/ai.service';
import { GradingNotificationService } from '../services/grading-notification.service';
import { VocabTrainerJobLockService } from '../services/vocab-trainer-job-lock.service';
import {
    AiJobCancelledError,
    classifyAiJobFailure,
    mayRecordGradingFailure,
    recordGradingFailure,
    remainingJobBudgetMs,
    StaleAiJobError,
    withAiCallTimeout,
} from '../utils/ai-job.util';

type AudioCompleted = { transcript?: string; markdownReport?: string; superseded?: boolean; trainerDeleted?: boolean };

type ApplyOutcome = { kind: 'applied'; attempt: AttemptOutcome } | { kind: 'already-applied' } | { kind: 'deleted' } | { kind: 'superseded' };

/** The Pass bar, out of 100. Same 70% bar as fill-in-blank, so every exam type counts a Pass the same way (#17). */
const PASS_SCORE = 70;

/**
 * Grades a translation-audio submit. The count is decided when the job is queued and stored in it. This processor applies that
 * count in the same transaction as the result and the grading state, the same way fill-in-blank does (#17).
 */
@Injectable()
@Processor(EReminderType.AUDIO_EVALUATION)
export class AudioEvaluationProcessor {
    public constructor(
        private readonly logger: LoggerService,
        private readonly aiService: AiService,
        private readonly vocabTrainerJobLockService: VocabTrainerJobLockService,
        private readonly notificationGateway: NotificationGateway,
        private readonly vocabTrainerRepository: VocabTrainerRepository,
        private readonly userRepository: UserRepository,
        private readonly vocabTrainerAttempt: VocabTrainerAttemptService,
        private readonly gradingNotifications: GradingNotificationService,
        private readonly dispatcher: AiJobDispatcherService,
    ) {}

    @Process({
        name: 'evaluate-audio',
        concurrency: QUEUE_CONFIG[EReminderType.AUDIO_EVALUATION].concurrency,
    })
    public async processAudioEvaluation(job: Job<AudioEvaluationJobData>): Promise<object> {
        const { fileId, targetDialogue, sourceLanguageCode, targetLanguageCode, sourceWords, targetStyle, targetAudience, userId, vocabTrainerId, lockToken } = job.data;

        const jobId = String(job.id ?? '');
        const scope = { trainerId: vocabTrainerId, jobType: 'audio' as const, userId };
        const ref: JobRef = { ...scope, userId, jobId, lockToken };
        // The submit time says which submit this job may write for. Jobs queued before #17 have none: the job time.
        const submittedAt = new Date(job.data.submittedAt ?? job.timestamp);
        // The count was decided when the job was queued. Older jobs have none: they match the row, which audio stored as not counting before #17.
        const countsAsAttempt = job.data.countsAsAttempt ?? false;
        // The download, transcribe and evaluate steps share one budget. It ends JOB_FINISH_MARGIN_SECONDS before Bull's job timeout.
        const jobStartedAt = Date.now();
        const jobBudgetMs = (VOCAB_TRAINER_AI_CONFIG.JOB_TIMEOUT_SECONDS - VOCAB_TRAINER_AI_CONFIG.JOB_FINISH_MARGIN_SECONDS) * 1000;
        const stepTimeoutMs = (capMs: number): number => Math.min(capMs, remainingJobBudgetMs(jobStartedAt, jobBudgetMs));
        const signal = this.dispatcher.beginRun(jobId);

        try {
            await this.dispatcher.throwIfCancelled(jobId);
            const ownsLock = await this.vocabTrainerJobLockService.isOwner(scope, jobId, lockToken);
            if (!ownsLock) {
                this.logger.warn(`Skipping stale audio evaluation job ${jobId} for user ${userId}`);
                throw new StaleAiJobError(jobId, userId);
            }

            await this.vocabTrainerJobLockService.refreshLock(scope, lockToken, job.attemptsMade);
            this.logger.info(`Processing audio evaluation job ${job.id} for user ${userId}`);

            // A retry after the attempt was applied must not call the AI or count again: it only re-sends the stored result.
            const current = await this.vocabTrainerRepository.findVocabTrainerByIdForUserMinimal(vocabTrainerId, userId);
            if (!current) {
                this.logger.warn(`Trainer ${vocabTrainerId} was deleted before audio job ${jobId} ran`);
                return this.finish(ref, { trainerDeleted: true });
            }
            if (isAttemptApplied(current, submittedAt)) {
                return this.finish(ref, await this.storedResult(vocabTrainerId));
            }

            // A newer submit replaced this one: do not call the AI for it (the check under the row lock below is the guard).
            if (isSupersededAttempt(await this.vocabTrainerRepository.findAttemptByTrainerId(vocabTrainerId, userId), submittedAt)) {
                this.logger.warn(`Audio job ${jobId} is superseded by a newer submit of trainer ${vocabTrainerId}: skipped`);
                return this.finish(ref, { superseded: true });
            }

            this.notificationGateway.emitAudioEvaluationProgress(userId, jobId, 'evaluating');

            const audioBuffer = await withAiCallTimeout(
                async (call) => this.aiService.downloadAudioFromCloudinary(fileId, call),
                'Audio download',
                stepTimeoutMs(VOCAB_TRAINER_AI_CONFIG.AI_CALL_TIMEOUT_SECONDS * 1000),
                signal,
            );
            const mimeType = 'audio/webm';

            const transcript = await withAiCallTimeout(
                async (call) => this.aiService.transcribeAudio(audioBuffer, mimeType, sourceLanguageCode, userId, call),
                'Audio transcription',
                stepTimeoutMs(VOCAB_TRAINER_AI_CONFIG.AI_CALL_TIMEOUT_SECONDS * 1000),
                signal,
            );

            const evaluationResult = await withAiCallTimeout(
                async (call) =>
                    this.aiService.evaluateTranslation(
                        {
                            targetDialogue,
                            transcript,
                            sourceLanguageCode,
                            targetLanguageCode,
                            sourceWords,
                            targetStyle,
                            targetAudience,
                            userId,
                            locale: job.data.locale,
                        },
                        call,
                    ),
                'Translation evaluation',
                stepTimeoutMs(VOCAB_TRAINER_AI_CONFIG.AI_EVALUATION_CALL_TIMEOUT_SECONDS * 1000),
                signal,
            );

            const markdownReport = this.aiService.formatMarkdownReport(evaluationResult, transcript);
            const overallStatus = evaluationResult.overallScore >= PASS_SCORE ? TrainerStatus.PASSED : TrainerStatus.FAILED;

            const user = await this.userRepository.findById(userId);
            if (!user) {
                throw new Error(`User ${userId} not found`);
            }

            await this.dispatcher.throwIfCancelled(jobId);
            // Serializable with retry: a write conflict (P2034) runs this callback again. The AI call stays outside it, so it never repeats.
            const outcome = await this.vocabTrainerRepository.runSerializableWithRetry(async (tx): Promise<ApplyOutcome> => {
                const trainer = await this.vocabTrainerRepository.lockAndFindForUpdate(tx, vocabTrainerId);
                if (!trainer) {
                    return { kind: 'deleted' };
                }
                // Inside the row lock: a cancel that set its flag before this point stops the write (it rolls back).
                await this.dispatcher.throwIfCancelled(jobId);
                if (isAttemptApplied(trainer, submittedAt)) {
                    return { kind: 'already-applied' };
                }
                // Read under the trainer row lock, so a newer submit cannot land between this check and the write (#17).
                if (isSupersededAttempt(await this.vocabTrainerRepository.findAttemptByTrainerId(vocabTrainerId, userId, tx), submittedAt)) {
                    return { kind: 'superseded' };
                }

                // Delete and create in one transaction: if the new result cannot be written, the old one stays (#17).
                await this.vocabTrainerRepository.deleteVocabTrainerResults(vocabTrainerId, tx);
                await this.vocabTrainerRepository.createVocabTrainerResult(
                    {
                        vocabTrainerId,
                        status: TrainerStatus.COMPLETED,
                        userSelected: transcript,
                        systemSelected: targetDialogue.map((d) => d.text).join(' '),
                        data: {
                            transcript,
                            markdownReport,
                        },
                    },
                    tx,
                );
                const attempt = await this.vocabTrainerAttempt.applyAttemptTx(tx, {
                    trainer,
                    user,
                    overallStatus,
                    counts: countsAsAttempt,
                    submittedAt,
                    countTime: trainer.countTime,
                    examUrl: `${process.env.FRONTEND_URL}/${trainer.id}/exam/${EQuestionType.TRANSLATION_AUDIO}`,
                });
                // Same transaction as the result and the Pass: a graded submit always has all of them (#17).
                await this.vocabTrainerRepository.markAttemptGraded(vocabTrainerId, userId, submittedAt, tx);

                return { kind: 'applied', attempt };
            });

            if (outcome.kind === 'deleted') {
                this.logger.warn(`Trainer ${vocabTrainerId} was deleted while audio job ${jobId} ran: nothing written`);
                return this.finish(ref, { trainerDeleted: true });
            }
            if (outcome.kind === 'already-applied') {
                return this.finish(ref, await this.storedResult(vocabTrainerId));
            }
            if (outcome.kind === 'superseded') {
                this.logger.warn(`Audio job ${jobId} was superseded while it ran: nothing written, no Pass counted`);
                return this.finish(ref, { superseded: true });
            }

            await this.vocabTrainerAttempt.afterCommit(outcome.attempt);
            // A completed trainer row is deleted and its completion bell already says so: no result bell for it (as fill-in-blank).
            if (!outcome.attempt.completed) {
                await this.gradingNotifications.notifyGraded({
                    trainerId: vocabTrainerId,
                    userId,
                    trainerName: outcome.attempt.trainerName,
                    examType: 'translation-audio',
                });
            }

            // Also stored by Bull as the job's return value, which the job-status endpoint serves.
            return this.finish(ref, { transcript, markdownReport });
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.logger.error(`Audio evaluation job ${job.id} failed: ${errorMessage}`);

            const { permanent, finalAttempt } = classifyAiJobFailure(job, error);
            if (finalAttempt) {
                const cancelled = error instanceof AiJobCancelledError;
                // Written before the event, so a client that asks next sees grading_failed. It never blocks the slot release.
                // A stale job writes only when no other job holds the trainer's lock: that job owns the submit now (#17).
                // A cancelled grading is marked failed too, so the user can grade it again. No failure event is sent for a cancel.
                if (await mayRecordGradingFailure(error, async () => this.vocabTrainerJobLockService.getActiveJob(scope))) {
                    const marked = await recordGradingFailure(
                        async () => this.vocabTrainerRepository.markAttemptGradingFailed(vocabTrainerId, userId, submittedAt),
                        this.logger,
                        jobId,
                    );
                    if (marked && !cancelled) {
                        await this.gradingNotifications.notifyFailed({ trainerId: vocabTrainerId, userId, examType: 'translation-audio' });
                    }
                }
                if (!cancelled) {
                    this.notificationGateway.emitAudioEvaluationProgress(userId, jobId, 'failed', { error: errorMessage });
                }
                await this.dispatcher.finishJob(ref);
            } else {
                this.notificationGateway.emitAudioEvaluationProgress(userId, jobId, 'evaluating');
            }
            if (permanent) {
                await job.discard();
            }

            throw error;
        } finally {
            this.dispatcher.endRun(jobId);
        }
    }

    /** The transcript and report that an earlier run stored. A retry sends these again and never calls the AI. */
    private async storedResult(vocabTrainerId: string): Promise<AudioCompleted> {
        const [row] = await this.vocabTrainerRepository.findResultsByTrainerId(vocabTrainerId);
        const data = (row?.data ?? {}) as { transcript?: string; markdownReport?: string };

        return { transcript: data.transcript, markdownReport: data.markdownReport };
    }

    /** Reports the outcome, frees the job's slot and lock, and returns the job's return value (served by the job-status endpoint). */
    private async finish(ref: JobRef, payload: AudioCompleted): Promise<AudioCompleted> {
        this.notificationGateway.emitAudioEvaluationProgress(ref.userId, ref.jobId, 'completed', { transcript: payload.transcript, markdownReport: payload.markdownReport });
        await this.dispatcher.finishJob(ref);
        this.logger.info(`Audio evaluation finished for user ${ref.userId}`);

        return payload;
    }
}
