import type { VocabTrainerQueueName } from '../constants/vocab-trainer-job.constants';
import type { ActiveVocabTrainerJob, VocabTrainerJobType } from '../dto/active-vocab-trainer-job.dto';
import type { TrainerQueueState } from '../dto/active-vocab-trainer-job.dto';
import { AudioEvaluationProducer } from '@/queues/producers/audio-evaluation.producer';
import { DialogueGenerationProducer } from '@/queues/producers/dialogue-generation.producer';
import { FillInBlankChoiceGenerationProducer } from '@/queues/producers/fill-in-blank-choice-generation.producer';
import { FillInBlankEvaluationProducer } from '@/queues/producers/fill-in-blank-evaluation.producer';
import { MultipleChoiceGenerationProducer } from '@/queues/producers/multiple-choice-generation.producer';
import { captureSentryException } from '@/shared';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bull';
import { randomUUID } from 'crypto';
import { ExamJobStatusDto } from '../../vocab-trainer/dto/exam-job-status.dto';
import { AiConflictException } from '../exceptions';
import {
    AttemptUndo,
    QueueAudioEvaluationParams,
    QueueDialogueGenerationParams,
    QueueFillInBlankChoiceGenerationParams,
    QueueFillInBlankEvaluationParams,
    QueueJobResult,
    QueueMultipleChoiceGenerationParams,
    QueueRegradeParams,
} from '../utils/ai-service-types.util';
import { ExamJobSnapshot, toExamJobStatus } from '../utils/exam-job-status.util';
import { AiJobDispatcherService, type CancelResult } from './ai-job-dispatcher.service';
import { VocabTrainerJobLockService } from './vocab-trainer-job-lock.service';

/** What every queued AI job knows about its owner, trainer and kind. */
type QueueJobParams = { userId: string; vocabTrainerId: string; jobType: VocabTrainerJobType; queueName: VocabTrainerQueueName };

/** Provider calls for a job over `wordCount` words, one call per 3 words (at least one). Used only for the wait estimate. */
export const estimateCallsFor = (wordCount: number): number => Math.max(1, Math.ceil(wordCount / 3));

/** Audio makes two provider calls (transcribe, then evaluate). Dialogue makes one. */
const AUDIO_CALLS = 2;
const SINGLE_CALL = 1;

const IN_USE_MESSAGE = 'Another exam is still being processed. Please wait for it to finish and try again.';
const STOPPING_MESSAGE = 'This exam is being stopped. Please wait a moment and try again.';

@Injectable()
export class AiQueueService {
    public constructor(
        private readonly audioEvaluationProducer: AudioEvaluationProducer,
        private readonly multipleChoiceProducer: MultipleChoiceGenerationProducer,
        private readonly fillInBlankChoiceProducer: FillInBlankChoiceGenerationProducer,
        private readonly fillInBlankProducer: FillInBlankEvaluationProducer,
        private readonly vocabTrainerJobLockService: VocabTrainerJobLockService,
        private readonly dialogueProducer: DialogueGenerationProducer,
        private readonly dispatcher: AiJobDispatcherService,
    ) {}

    public async queueAudioEvaluation(params: QueueAudioEvaluationParams): Promise<QueueJobResult> {
        const { decideAttempt, recordAttempt, ...jobParams } = params;

        return this.withUserActiveJobLock(jobParams, AUDIO_CALLS, async () => {
            const decision = await decideAttempt();
            return { decision, undo: await recordAttempt(decision) };
        });
    }

    public async queueMultipleChoiceGeneration(params: QueueMultipleChoiceGenerationParams): Promise<QueueJobResult> {
        return this.withUserActiveJobLock(params, estimateCallsFor(params.vocabList.length));
    }

    public async queueDialogueGeneration(params: QueueDialogueGenerationParams): Promise<QueueJobResult> {
        return this.withUserActiveJobLock(params, SINGLE_CALL);
    }

    public async queueFillInBlankChoiceGeneration(params: QueueFillInBlankChoiceGenerationParams): Promise<QueueJobResult> {
        return this.withUserActiveJobLock(params, estimateCallsFor(params.vocabList.length));
    }

    public async queueFillInBlankEvaluation(params: QueueFillInBlankEvaluationParams): Promise<QueueJobResult> {
        const { decideAttempt, recordAttempt, ...jobParams } = params;

        // Decided and recorded here, under the trainer's job lock: a submit that joins the running job never gets this far (#42, D-ai; #17).
        return this.withUserActiveJobLock(jobParams, estimateCallsFor(params.evaluations.length), async () => {
            const decision = await decideAttempt();
            return { decision, undo: await recordAttempt(decision) };
        });
    }

    /**
     * Regrades a failed submit with the answers it stored. It takes the trainer's job lock like any job, but never re-attaches
     * to a running job: a regrade is its own action, so a second one is refused with 409.
     */
    public async queueRegrade(params: QueueRegradeParams): Promise<QueueJobResult> {
        const { userId, vocabTrainerId, jobType, queueName, claim } = params;
        const jobId = randomUUID();
        const acquireResult = await this.vocabTrainerJobLockService.acquireOrGetActive(userId, vocabTrainerId, queueName, jobType, jobId);

        if (!acquireResult.acquired) {
            throw new AiConflictException(IN_USE_MESSAGE);
        }

        const { job } = acquireResult;
        let claimed: Awaited<ReturnType<QueueRegradeParams['claim']>> | undefined;
        try {
            claimed = await claim();
            const data = { ...claimed.payload, jobType, queueName, jobId: job.jobId, lockToken: job.lockToken };
            await this.dispatcher.submit({
                jobId: job.jobId,
                userId,
                trainerId: vocabTrainerId,
                jobType,
                queueName,
                lockToken: job.lockToken,
                estimatedCalls: SINGLE_CALL,
                data,
            });

            return { jobId: job.jobId };
        } catch (error) {
            await this.undoAttempt(claimed?.rollback);
            await this.vocabTrainerJobLockService.releaseIfOwned({ trainerId: vocabTrainerId, jobType }, job.lockToken);
            throw error;
        }
    }

    /** The active job of this user on this trainer (queued or running), or null. Used to refuse a multiple-choice submit during an AI job. */
    public async getActiveJobForTrainer(userId: string, vocabTrainerId: string): Promise<ActiveVocabTrainerJob | null> {
        const jobs = await this.vocabTrainerJobLockService.getActiveJobsForTrainer(vocabTrainerId);
        return jobs.find((job) => job.userId === userId) ?? null;
    }

    /**
     * Queue state of the active job of each trainer of this user (B10). A trainer with no active job is not in the map,
     * unless its last generation failed for good: then it is `failed`.
     * A job still in the dispatcher's pending list is `queued`; a job already in Bull is `running`, with its batch progress.
     */
    public async getQueueStatesForTrainers(userId: string, trainerIds: string[]): Promise<Map<string, TrainerQueueState>> {
        const entries = await Promise.all(
            trainerIds.map(async (trainerId): Promise<[string, TrainerQueueState] | null> => {
                const job = await this.getActiveJobForTrainer(userId, trainerId);
                if (!job) {
                    return (await this.dispatcher.isGenerationFailed(trainerId)) ? [trainerId, { state: 'failed' }] : null;
                }

                const pending = await this.dispatcher.findPendingJob(userId, trainerId, job.jobId);
                if (pending) {
                    return [trainerId, { state: 'queued', estimateSeconds: await this.dispatcher.estimateWaitSeconds(pending) }];
                }

                if (await this.dispatcher.isCancelled(job.jobId)) {
                    return [trainerId, { state: 'stopping' }];
                }

                return [trainerId, { state: 'running', progress: job.progress }];
            }),
        );

        return new Map(entries.filter((entry): entry is [string, TrainerQueueState] => entry !== null));
    }

    /** Cancels a queued or running job of this user and trainer. `unknown` when it is not one of theirs or it already ended. */
    public async cancelJob(userId: string, vocabTrainerId: string, jobId: string): Promise<CancelResult> {
        return this.dispatcher.cancel(userId, vocabTrainerId, jobId);
    }

    /**
     * Lets a client that missed the socket event recover. A job of another user or trainer is reported as `unknown`.
     * A job waiting for the dispatcher is `queued`, with an estimate. A running generation carries its batch progress.
     */
    public async getJobStatus(userId: string, vocabTrainerId: string, jobId: string): Promise<ExamJobStatusDto> {
        const producers: Array<[VocabTrainerQueueName, { getJob: (id: string) => Promise<Job | undefined> }]> = [
            ['audio-evaluation', this.audioEvaluationProducer],
            ['multiple-choice-generation', this.multipleChoiceProducer],
            ['fill-in-blank-choice-generation', this.fillInBlankChoiceProducer],
            ['fill-in-blank-evaluation', this.fillInBlankProducer],
            ['dialogue-generation', this.dialogueProducer],
        ];

        for (const [queueName, producer] of producers) {
            const job = await producer.getJob(jobId);
            if (!job) {
                continue;
            }

            const data = job.data as { userId?: string; vocabTrainerId?: string; jobType?: VocabTrainerJobType };
            if (data.userId !== userId || data.vocabTrainerId !== vocabTrainerId || !data.jobType) {
                break;
            }

            const lock = await this.vocabTrainerJobLockService.getActiveJob({ trainerId: vocabTrainerId, jobType: data.jobType });
            const snapshot: ExamJobSnapshot = {
                jobId,
                queueName,
                state: await job.getState(),
                returnvalue: job.returnvalue,
                failedReason: job.failedReason,
                progress: lock?.jobId === jobId ? lock.progress : undefined,
            };
            const status = toExamJobStatus(snapshot, jobId);
            // A cancelled job still in the queue is stopping: its next check ends it. A finished job keeps its real status.
            if (status.status !== 'completed' && status.status !== 'failed' && status.status !== 'unknown' && (await this.dispatcher.isCancelled(jobId))) {
                return new ExamJobStatusDto({ jobId, status: 'stopping', progress: status.progress });
            }
            return status;
        }

        const pending = await this.dispatcher.findPendingJob(userId, vocabTrainerId, jobId);
        if (pending) {
            return new ExamJobStatusDto({ jobId, status: 'queued', estimateSeconds: await this.dispatcher.estimateWaitSeconds(pending) });
        }

        return toExamJobStatus(undefined, jobId);
    }

    private async undoAttempt(undo: AttemptUndo | undefined): Promise<void> {
        if (!undo) {
            return;
        }
        try {
            await undo();
        } catch (error: unknown) {
            // The lock is still released by the caller. A failed undo is reported, not thrown over the original error.
            captureSentryException(error);
        }
    }

    /**
     * Takes the trainer's job lock, records the submit when `begin` is given, then hands the job to the dispatcher. A running or
     * queued job of the same trainer and kind is joined (no `begin`, nothing recorded). If the hand-over fails, the recorded submit
     * is undone and the lock released.
     */
    private async withUserActiveJobLock<T extends QueueJobParams, D extends object = object>(
        params: T,
        estimatedCalls: number,
        begin?: () => Promise<{ decision: D; undo: AttemptUndo }>,
    ): Promise<QueueJobResult> {
        const jobId = randomUUID();
        const acquireResult = await this.vocabTrainerJobLockService.acquireOrGetActive(params.userId, params.vocabTrainerId, params.queueName, params.jobType, jobId);

        if (!acquireResult.acquired) {
            // A cancelled job still holds the lock until its processor stops. Joining it would hand back a job that is ending.
            if (await this.dispatcher.isCancelled(acquireResult.activeJob.jobId)) {
                throw new AiConflictException(STOPPING_MESSAGE);
            }
            // Same trainer and same type: a refresh or a double submit. Re-attach to the job that holds the lock.
            return {
                jobId: acquireResult.activeJob.jobId,
                activeJob: this.vocabTrainerJobLockService.toResponse(acquireResult.activeJob),
            };
        }

        const { job } = acquireResult;
        let started: { decision: D; undo: AttemptUndo } | undefined;
        try {
            started = begin ? await begin() : undefined;

            await this.dispatcher.submit({
                jobId: job.jobId,
                userId: params.userId,
                trainerId: params.vocabTrainerId,
                jobType: params.jobType,
                queueName: params.queueName,
                lockToken: job.lockToken,
                estimatedCalls,
                data: { ...params, ...started?.decision, jobId: job.jobId, lockToken: job.lockToken },
            });

            return { jobId: job.jobId };
        } catch (error) {
            await this.undoAttempt(started?.undo);
            await this.vocabTrainerJobLockService.releaseIfOwned({ trainerId: params.vocabTrainerId, jobType: params.jobType }, job.lockToken);
            throw error;
        }
    }
}
