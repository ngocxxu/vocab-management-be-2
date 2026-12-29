import { QUEUE_CONFIG } from '@/queues/config/queue.config';
import type { FillInBlankEvaluationJobData } from '@/queues/interfaces/job-payloads';
import { captureSentryException, LoggerService } from '@/shared';
import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { TrainerStatus } from '@prisma/client';
import type { Job } from 'bull';
import { UserRepository } from '../../identity/user/repositories';
import { NotificationGateway } from '../../platform/events/gateway/notification.gateway';
import { EReminderType } from '../../reminder/utils';
import { VocabMasteryService } from '../../vocab/services/vocab-mastery.service';
import { VocabTrainerRepository } from '../../vocab-trainer/repositories';
import { AttemptOutcome, VocabTrainerAttemptService } from '../../vocab-trainer/services/vocab-trainer-attempt.service';
import { EQuestionType } from '../../vocab-trainer/utils';
import { isAttemptApplied, isSupersededAttempt, regradePassChange } from '../../vocab-trainer/utils/pass-rules.util';
import { AiJobDispatcherService, type JobRef } from '../services/ai-job-dispatcher.service';
import { AiService } from '../services/ai.service';
import { GradingNotificationService } from '../services/grading-notification.service';
import { VocabTrainerJobLockService } from '../services/vocab-trainer-job-lock.service';
import {
    AiJobCancelledError,
    aiCallFailureKind,
    classifyAiJobFailure,
    mayRecordGradingFailure,
    recordGradingFailure,
    requireAllGraded,
    StaleAiJobError,
} from '../utils/ai-job.util';

type ResultData = { explanation?: string; content?: string | null };

type ResultPayload = { status: TrainerStatus; userSelected: string; systemSelected: string; data?: ResultData };

type CompletedPayload = { results: ResultPayload[]; trainerDeleted?: boolean; superseded?: boolean; adminRegradeStopped?: boolean };

type ApplyOutcome =
    | { kind: 'deleted' }
    | { kind: 'already-applied' }
    | { kind: 'superseded' }
    | { kind: 'admin-stop' }
    | { kind: 'regraded'; verdictChanged: boolean; passed: boolean; trainerName: string }
    | { kind: 'applied'; attempt: AttemptOutcome };

@Injectable()
@Processor(EReminderType.FILL_IN_BLANK_EVALUATION)
export class FillInBlankEvaluationProcessor {
    public constructor(
        private readonly logger: LoggerService,
        private readonly aiService: AiService,
        private readonly vocabTrainerJobLockService: VocabTrainerJobLockService,
        private readonly notificationGateway: NotificationGateway,
        private readonly vocabTrainerRepository: VocabTrainerRepository,
        private readonly userRepository: UserRepository,
        private readonly vocabMasteryService: VocabMasteryService,
        private readonly vocabTrainerAttempt: VocabTrainerAttemptService,
        private readonly gradingNotifications: GradingNotificationService,
        private readonly dispatcher: AiJobDispatcherService,
    ) {}

    @Process({
        name: 'evaluate-answers',
        concurrency: QUEUE_CONFIG[EReminderType.FILL_IN_BLANK_EVALUATION].concurrency,
    })
    public async processFillInBlankEvaluation(job: Job<FillInBlankEvaluationJobData>): Promise<object> {
        const { vocabTrainerId, evaluations, answerSubmissions, userId, lockToken } = job.data;
        const jobId = String(job.id ?? '');
        const scope = { trainerId: vocabTrainerId, jobType: 'fill-in-blank' as const };
        const ref: JobRef = { ...scope, userId, jobId, lockToken };
        // Bull counts the failed attempts so far, so this run is the next one.
        const attemptNumber = job.attemptsMade + 1;
        // The decision and the submit time were stored when the job was queued. This run applies them, it never decides again.
        const countsAsAttempt = job.data.countsAsAttempt ?? true;
        // An admin regrade (#67) grades a submit that is already applied again: it replaces the results and counts nothing.
        const adminRegrade = job.data.adminRegrade === true;
        const submittedAt = new Date(job.data.submittedAt ?? job.timestamp);
        const signal = this.dispatcher.beginRun(jobId);

        try {
            await this.dispatcher.throwIfCancelled(jobId);
            const ownsLock = await this.vocabTrainerJobLockService.isOwner(scope, jobId, lockToken);
            if (!ownsLock) {
                this.logger.warn(`Skipping stale fill-in-blank evaluation job ${jobId} for user ${userId}`);
                throw new StaleAiJobError(jobId, userId);
            }

            await this.vocabTrainerJobLockService.refreshLock(scope, lockToken, job.attemptsMade);
            this.logger.info(`Processing fill-in-blank evaluation job ${job.id} for user ${userId}`);

            // A retry after the attempt was applied must not call the AI or count again: it only re-sends the stored result.
            const current = await this.vocabTrainerRepository.findVocabTrainerByIdForUserMinimal(vocabTrainerId, userId);
            if (!current) {
                this.logger.warn(`Trainer ${vocabTrainerId} was deleted before fill-in-blank job ${jobId} ran`);
                return this.complete(ref, { results: [], trainerDeleted: true });
            }
            if (!adminRegrade && isAttemptApplied(current, submittedAt)) {
                const stored = await this.vocabTrainerRepository.findResultsByTrainerId(vocabTrainerId);
                return this.complete(ref, { results: stored.map((row) => this.toResultPayload(row)) });
            }
            // A newer submit replaced this one: do not call the AI for it (the check under the row lock below is the guard).
            const latest = await this.vocabTrainerRepository.findAttemptByTrainerId(vocabTrainerId, userId);
            if (isSupersededAttempt(latest, submittedAt)) {
                this.logger.warn(`Fill-in-blank job ${jobId} is superseded by a newer submit of trainer ${vocabTrainerId}: skipped`);
                return this.complete(ref, { results: [], superseded: true });
            }

            this.notificationGateway.emitFillInBlankEvaluationProgress(userId, jobId, 'evaluating');

            // No job-wide timeout: each grading batch has its own timeout inside the service. Each finished batch renews the lock and stores progress.
            const evaluationResults = await this.aiService.evaluateAllFillInBlankAnswers(
                evaluations.map((evaluation) => ({
                    vocab: evaluation.vocab,
                    userAnswer: evaluation.userAnswer,
                    systemAnswer: evaluation.systemAnswer,
                    questionType: evaluation.questionType,
                    questionText: evaluation.questionText,
                })),
                userId,
                job.data.locale,
                { jobId, attempt: attemptNumber },
                {
                    jobKey: `${vocabTrainerId}:${jobId}`,
                    signal,
                    isCancelled: async () => this.dispatcher.isCancelled(jobId),
                    onBatchDone: async (progress) => {
                        await this.vocabTrainerJobLockService.refreshLock(scope, lockToken, job.attemptsMade, progress);
                    },
                },
            );
            // A submitted answer with no result fails this attempt (retryable). Nothing is written from a guessed grade.
            const grades = requireAllGraded(evaluationResults, evaluations.length);

            const createResults = evaluations.map((evaluation, index) => {
                const result = grades[index];
                return {
                    vocabTrainerId,
                    vocabId: evaluation.vocabId,
                    status: result.isCorrect ? TrainerStatus.PASSED : TrainerStatus.FAILED,
                    userSelected: evaluation.userAnswer,
                    systemSelected: evaluation.systemAnswer,
                    // The question text is stored for display only. It is never used for the status above (#17).
                    data: { explanation: result.explanation || undefined, content: evaluation.content ?? null },
                };
            });
            const completedResults: CompletedPayload = { results: createResults.map((result) => this.toResultPayload(result)) };

            const correctAnswers = grades.filter((r) => r.isCorrect).length;
            const scorePercentage = (correctAnswers / answerSubmissions.length) * 100;
            const overallStatus = scorePercentage >= 70 ? TrainerStatus.PASSED : TrainerStatus.FAILED;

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
                if (!adminRegrade && isAttemptApplied(trainer, submittedAt)) {
                    return { kind: 'already-applied' };
                }
                // Read under the trainer row lock, so a newer submit cannot land between this check and the write (#17).
                const latestSubmit = await this.vocabTrainerRepository.findAttemptByTrainerId(vocabTrainerId, userId, tx);
                if (isSupersededAttempt(latestSubmit, submittedAt)) {
                    return { kind: 'superseded' };
                }

                // An admin regrade (#67) moves the Pass only when the verdict flips. A flip that would complete the trainer is not applied.
                const passed = overallStatus === TrainerStatus.PASSED;
                const regrade = adminRegrade
                    ? regradePassChange({
                          counts: countsAsAttempt,
                          previousPassed: trainer.status === TrainerStatus.PASSED,
                          passed,
                          passes: trainer.reminderRepeat,
                          maxRepeat: trainer.reminderMaxRepeat,
                      })
                    : null;
                if (regrade?.completes) {
                    return { kind: 'admin-stop' };
                }

                await this.vocabTrainerRepository.deleteVocabTrainerResults(vocabTrainerId, tx);
                await this.vocabTrainerRepository.createVocabTrainerResultsMany(createResults, tx);
                if (regrade) {
                    // The streak, reminders and mastery were decided at the submit and stay as they were.
                    await this.vocabTrainerRepository.markAttemptGraded(vocabTrainerId, userId, submittedAt, tx);
                    if (regrade.verdictChanged) {
                        await this.vocabTrainerRepository.updateVocabTrainerWithIncludes(vocabTrainerId, { status: overallStatus, reminderRepeat: regrade.passes }, tx);
                    }
                    return { kind: 'regraded', verdictChanged: regrade.verdictChanged, passed, trainerName: trainer.name };
                }
                const attempt = await this.vocabTrainerAttempt.applyAttemptTx(tx, {
                    trainer,
                    user,
                    overallStatus,
                    counts: countsAsAttempt,
                    submittedAt,
                    countTime: trainer.countTime,
                    examUrl: `${process.env.FRONTEND_URL}/${trainer.id}/exam/${EQuestionType.FILL_IN_THE_BLANK}`,
                });
                // Same transaction as the results: a graded submit always has its results (#17).
                await this.vocabTrainerRepository.markAttemptGraded(vocabTrainerId, userId, submittedAt, tx);

                return { kind: 'applied', attempt };
            });

            if (outcome.kind === 'deleted') {
                this.logger.warn(`Trainer ${vocabTrainerId} was deleted while fill-in-blank job ${jobId} ran: nothing written`);
                return this.complete(ref, { ...completedResults, trainerDeleted: true });
            }
            if (outcome.kind === 'already-applied') {
                return this.complete(ref, completedResults);
            }
            if (outcome.kind === 'superseded') {
                this.logger.warn(`Fill-in-blank job ${jobId} was superseded while it ran: nothing written, no Pass counted`);
                return this.complete(ref, { results: [], superseded: true });
            }
            if (outcome.kind === 'admin-stop') {
                // A flip that would complete the trainer is not applied: nothing was written, and the submit goes back to graded.
                this.logger.warn(`Admin regrade of trainer ${vocabTrainerId} not applied: its Pass would complete the trainer`);
                await this.vocabTrainerRepository.restoreAttemptAfterAdminRegrade(vocabTrainerId, userId, submittedAt);
                return this.complete(ref, { results: [], adminRegradeStopped: true });
            }
            if (outcome.kind === 'regraded') {
                // An admin regrade: no mastery and no counting. The learner hears about it only when the verdict changed (#67).
                if (outcome.verdictChanged) {
                    await this.gradingNotifications.notifyRegraded({
                        trainerId: vocabTrainerId,
                        userId,
                        trainerName: outcome.trainerName,
                        examType: 'fill-in-blank',
                        passed: outcome.passed,
                    });
                }
                return this.complete(ref, completedResults);
            }

            await this.recordMastery(createResults, userId);
            await this.vocabTrainerAttempt.afterCommit(outcome.attempt);
            // A completed trainer row is deleted and its completion bell already says so: no result bell for it.
            if (!outcome.attempt.completed) {
                await this.gradingNotifications.notifyGraded({ trainerId: vocabTrainerId, userId, trainerName: outcome.attempt.trainerName, examType: 'fill-in-blank' });
            }

            return this.complete(ref, completedResults);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const { permanent, finalAttempt } = classifyAiJobFailure(job, error);
            // One line per failed attempt. The kind comes from the error class only: the message can quote the student's answer, so it is not logged.
            const errorName = error instanceof Error ? error.name : typeof error;
            this.logger.error(`Fill-in-blank evaluation job ${jobId} attempt ${attemptNumber} failed: kind=${aiCallFailureKind(error)} error=${errorName} final=${finalAttempt}`);

            if (finalAttempt) {
                const cancelled = error instanceof AiJobCancelledError;
                // Written before the event, so a client that asks next sees grading_failed. It never blocks the slot release.
                // A stale job writes only when no other job holds the trainer's lock: that job owns the submit now (#17).
                // A cancelled grading is marked failed too, so the user can grade it again. No failure event is sent for a cancel.
                if (await mayRecordGradingFailure(error, async () => this.vocabTrainerJobLockService.getActiveJob(scope))) {
                    if (adminRegrade) {
                        // An admin regrade never fails the submit: the graded result stays, and the regrade can start again (#67).
                        await recordGradingFailure(
                            async () => this.vocabTrainerRepository.restoreAttemptAfterAdminRegrade(vocabTrainerId, userId, submittedAt),
                            this.logger,
                            jobId,
                        );
                    } else {
                        const marked = await recordGradingFailure(
                            async () => this.vocabTrainerRepository.markAttemptGradingFailed(vocabTrainerId, userId, submittedAt),
                            this.logger,
                            jobId,
                        );
                        if (marked && !cancelled) {
                            await this.gradingNotifications.notifyFailed({ trainerId: vocabTrainerId, userId, examType: 'fill-in-blank' });
                        }
                    }
                }
                // The learner's result is still the graded one, so an admin regrade sends the learner no failure event.
                if (!cancelled && !adminRegrade) {
                    this.notificationGateway.emitFillInBlankEvaluationProgress(userId, jobId, 'failed', { error: errorMessage });
                }
                await this.dispatcher.finishJob(ref);
            } else {
                this.notificationGateway.emitFillInBlankEvaluationProgress(userId, jobId, 'evaluating');
            }
            if (permanent) {
                await job.discard();
            }

            throw error;
        } finally {
            this.dispatcher.endRun(jobId);
        }
    }

    /** Reports the result to the client, frees the job's slot and lock, and returns the job's return value (served by the job-status endpoint). */
    private async complete(ref: JobRef, payload: CompletedPayload): Promise<CompletedPayload> {
        this.notificationGateway.emitFillInBlankEvaluationProgress(ref.userId, ref.jobId, 'completed', payload);
        await this.dispatcher.finishJob(ref);
        this.logger.info(`Fill-in-blank evaluation job ${ref.jobId} completed successfully`);

        return payload;
    }

    /** Mastery runs after the commit and is best effort: a failure is logged, the attempt stays applied. */
    private async recordMastery(results: Array<{ vocabId: string; status: TrainerStatus }>, userId: string): Promise<void> {
        try {
            for (const result of results) {
                await this.vocabMasteryService.updateMastery(result.vocabId, userId, result.status === TrainerStatus.PASSED);
            }
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`Mastery update failed after fill-in-blank attempt: ${message}`);
            captureSentryException(error);
        }
    }

    private toResultPayload(result: { status: TrainerStatus; userSelected: string; systemSelected: string; data: unknown }): ResultPayload {
        return {
            status: result.status,
            userSelected: result.userSelected,
            systemSelected: result.systemSelected,
            data: this.toResultData(result.data),
        };
    }

    /** Stored results keep the explanation and question text as JSON; only string or null values are sent back. */
    private toResultData(data: unknown): ResultData | undefined {
        if (typeof data !== 'object' || data === null) {
            return undefined;
        }
        const { explanation, content } = data as { explanation?: unknown; content?: unknown };
        const explanationText = typeof explanation === 'string' ? explanation : undefined;
        const contentText = typeof content === 'string' || content === null ? content : undefined;
        if (explanationText === undefined && contentText === undefined) {
            return undefined;
        }

        return { explanation: explanationText, content: contentText };
    }
}
