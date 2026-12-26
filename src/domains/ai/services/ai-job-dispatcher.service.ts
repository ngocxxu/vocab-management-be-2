import type { VocabTrainerQueueName } from '../constants/vocab-trainer-job.constants';
import type { VocabTrainerJobType } from '../dto/active-vocab-trainer-job.dto';
import type {
    AudioEvaluationJobData,
    DialogueGenerationJobData,
    FillInBlankChoiceGenerationJobData,
    FillInBlankEvaluationJobData,
    MultipleChoiceGenerationJobData,
} from '@/queues/interfaces/job-payloads';
import { AudioEvaluationProducer } from '@/queues/producers/audio-evaluation.producer';
import type { BaseProducer } from '@/queues/producers/base.producer';
import { DialogueGenerationProducer } from '@/queues/producers/dialogue-generation.producer';
import { FillInBlankChoiceGenerationProducer } from '@/queues/producers/fill-in-blank-choice-generation.producer';
import { FillInBlankEvaluationProducer } from '@/queues/producers/fill-in-blank-evaluation.producer';
import { MultipleChoiceGenerationProducer } from '@/queues/producers/multiple-choice-generation.producer';
import { captureSentryException, LoggerService, RedisService } from '@/shared';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { NotificationGateway } from '../../platform/events/gateway/notification.gateway';
import { VocabTrainerRepository } from '../../vocab-trainer/repositories';
import {
    AI_CANCEL_FLAG_TTL_SECONDS,
    AI_DISPATCH_KEYS,
    AI_ESTIMATE_FALLBACK_CALL_MS,
    AI_ESTIMATE_SAMPLE_CALLS,
    AI_GENERATION_FAILED_TTL_SECONDS,
} from '../constants/ai-dispatch.constant';
import { deleteBatchCache } from '../utils/ai-batch.util';
import { AiJobCancelledError } from '../utils/ai-job.util';
import { AiCallLogService } from './ai-call-log.service';
import { AiDispatchSettingsService } from './ai-dispatch-settings.service';
import { ADMIT_SCRIPT, CANCEL_QUEUED_SCRIPT, ENQUEUE_SCRIPT, RELEASE_SCRIPT } from './ai-dispatch.scripts';
import { VocabTrainerJobLockService } from './vocab-trainer-job-lock.service';

/** One AI job as the user submitted it. `data` is the Bull job data (it already carries jobId and lockToken). */
export interface DispatchJob {
    jobId: string;
    userId: string;
    trainerId: string;
    jobType: VocabTrainerJobType;
    queueName: VocabTrainerQueueName;
    lockToken: string;
    /** Provider calls the job is expected to make. Used only for the wait estimate. */
    estimatedCalls: number;
    data: object;
}

export type PendingJob = DispatchJob & { queuedAt: string };

/** The running entry of a user: the job's identity, without its data. */
export type RunningJob = Omit<DispatchJob, 'data'>;

/** What the processor and the cancel path need to end a job. */
export type JobRef = Pick<RunningJob, 'userId' | 'trainerId' | 'jobType' | 'jobId' | 'lockToken'>;

/** Result of a cancel. `submittedAt` is set only for a queued job that had one (grading jobs). */
export type CancelResult =
    | { outcome: 'queued'; jobType: VocabTrainerJobType; submittedAt?: string }
    | { outcome: 'running'; jobType: VocabTrainerJobType }
    | { outcome: 'unknown' };

const READY_KEY = AI_DISPATCH_KEYS.ready;
const RUNNING_KEY = AI_DISPATCH_KEYS.running;
const PENDING_PREFIX = AI_DISPATCH_KEYS.pendingPrefix;
const RUNNING_JOB_PREFIX = AI_DISPATCH_KEYS.runningJobPrefix;

/**
 * Admits AI jobs to Bull. A user has at most one running job. Users take turns (round-robin). At most M jobs run in total.
 * The state lives in Redis and every change is one Lua script, so two workers cannot admit two jobs of one user.
 * See docs/adr/0011-ai-job-dispatcher.md.
 */
@Injectable()
export class AiJobDispatcherService {
    /** Abort handle of each job that runs in this process. A cancel here aborts the provider call in flight. */
    private readonly runs = new Map<string, AbortController>();

    public constructor(
        private readonly redisService: RedisService,
        private readonly lockService: VocabTrainerJobLockService,
        private readonly settings: AiDispatchSettingsService,
        private readonly callLog: AiCallLogService,
        private readonly logger: LoggerService,
        private readonly audioEvaluationProducer: AudioEvaluationProducer,
        private readonly multipleChoiceProducer: MultipleChoiceGenerationProducer,
        private readonly fillInBlankChoiceProducer: FillInBlankChoiceGenerationProducer,
        private readonly fillInBlankProducer: FillInBlankEvaluationProducer,
        private readonly dialogueProducer: DialogueGenerationProducer,
        private readonly notifications: NotificationGateway,
        private readonly vocabTrainerRepository: VocabTrainerRepository,
    ) {}

    /** Puts a job at the end of its user's pending list, then admits whatever the limits allow. */
    public async submit(job: DispatchJob): Promise<void> {
        // A new job replaces the failure the trainer row showed.
        await this.redisService.client.del(AI_DISPATCH_KEYS.generationFailed(job.trainerId));
        const pending: PendingJob = { ...job, queuedAt: new Date().toISOString() };
        await this.redisService.client.eval(ENQUEUE_SCRIPT, 2, READY_KEY, RUNNING_KEY, job.userId, JSON.stringify(pending), PENDING_PREFIX);
        this.notifyTrainer(job, 'queued');
        await this.drain(job.jobId);
    }

    /**
     * Admits pending jobs one by one while fewer than M jobs run. Each admitted job goes to Bull. When `submittedJobId` is given and
     * that job cannot reach Bull, its slot and lock are freed and the error is thrown to the caller after the other jobs are admitted.
     */
    public async drain(submittedJobId?: string): Promise<void> {
        const { maxRunning } = await this.settings.read();
        let submittedError: unknown;

        for (;;) {
            const raw = (await this.redisService.client.eval(ADMIT_SCRIPT, 2, READY_KEY, RUNNING_KEY, String(maxRunning), PENDING_PREFIX, RUNNING_JOB_PREFIX)) as string | null;
            if (!raw) {
                break;
            }

            const admitted = JSON.parse(raw) as PendingJob;
            try {
                await this.startAdmitted(admitted);
            } catch (error: unknown) {
                if (admitted.jobId === submittedJobId) {
                    submittedError = error;
                }
            }
        }

        if (submittedError !== undefined) {
            throw submittedError;
        }
    }

    /**
     * Called once per job when it ends for good: success, final failure, cancel or stale. Frees the lock and the slot, then admits
     * the next job. It never throws, so a Redis error cannot hide the job's own result. The recovery tick frees a slot left behind.
     */
    public async finishJob(job: JobRef): Promise<void> {
        try {
            await this.freeSlot(job);
            this.notifyTrainer(job, 'ended');
            await this.drain();
        } catch (error: unknown) {
            captureSentryException(error);
            this.logger.error(`Could not finish AI job ${job.jobId}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Cancels a job of this user and trainer. A queued job is removed and its lock freed at once: no processor will run for it.
     * A running job is flagged, its call is aborted and its batch cache is deleted. Its lock and slot are NOT freed here: the
     * processor frees them in finishJob when it stops, so a new run cannot overlap the old one. Emits 'stopping' for a running job.
     * Returns what it found; for a queued job, the job type and the submit time, so the caller can fix the grading state of that submit.
     */
    public async cancel(userId: string, trainerId: string, jobId: string): Promise<CancelResult> {
        const removed = (await this.redisService.client.eval(CANCEL_QUEUED_SCRIPT, 1, READY_KEY, userId, jobId, PENDING_PREFIX, trainerId)) as string | null;
        if (removed) {
            const job = JSON.parse(removed) as PendingJob;
            await this.lockService.releaseIfOwned({ trainerId, jobType: job.jobType }, job.lockToken);
            await deleteBatchCache(this.redisService, `${trainerId}:${jobId}`);
            this.notifyTrainer(job, 'ended');
            const submittedAt = (job.data as { submittedAt?: string }).submittedAt;
            return { outcome: 'queued', jobType: job.jobType, submittedAt };
        }

        const running = await this.getRunningJob(userId);
        if (running?.jobId !== jobId || running.trainerId !== trainerId) {
            return { outcome: 'unknown' };
        }

        await this.redisService.client.set(AI_DISPATCH_KEYS.cancel(jobId), '1', 'EX', AI_CANCEL_FLAG_TTL_SECONDS);
        // The flag is set first. Then wait for the trainer row lock: a write that already holds it finishes, and every later
        // write takes the lock after this point and sees the flag (see runGuardedWrite).
        await this.vocabTrainerRepository.runSerializableWithRetry(async (tx) => this.vocabTrainerRepository.lockAndFindForUpdate(tx, trainerId));
        this.runs.get(jobId)?.abort(new AiJobCancelledError(jobId));
        await deleteBatchCache(this.redisService, `${trainerId}:${jobId}`);
        await this.removeWaitingBullJob(running.queueName, jobId);
        this.notifyTrainer(running, 'stopping');
        return { outcome: 'running', jobType: running.jobType };
    }

    /** Whether the job was cancelled. Checked before each batch and before any write, so a cancel on another instance also stops the job. */
    public async isCancelled(jobId: string): Promise<boolean> {
        return (await this.redisService.client.exists(AI_DISPATCH_KEYS.cancel(jobId))) === 1;
    }

    /**
     * Runs a job's write under the trainer row lock and checks the cancel flag inside it. A cancelled job throws
     * AiJobCancelledError and the write rolls back, so a cancel cannot land between the check and the write.
     */
    public async runGuardedWrite<T>(jobId: string, trainerId: string, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
        return this.vocabTrainerRepository.runSerializableWithRetry(async (tx) => {
            await this.vocabTrainerRepository.lockAndFindForUpdate(tx, trainerId);
            await this.throwIfCancelled(jobId);
            return write(tx);
        });
    }

    /** Records that a generation of this trainer failed for good. The row shows Retry until the next submit clears it. */
    public async markGenerationFailed(trainerId: string): Promise<void> {
        await this.redisService.client.set(AI_DISPATCH_KEYS.generationFailed(trainerId), '1', 'EX', AI_GENERATION_FAILED_TTL_SECONDS);
    }

    /** Whether the last generation of this trainer failed for good and no job was submitted since. */
    public async isGenerationFailed(trainerId: string): Promise<boolean> {
        return (await this.redisService.client.exists(AI_DISPATCH_KEYS.generationFailed(trainerId))) === 1;
    }

    /** Throws AiJobCancelledError when the job was cancelled. Call it before a write. */
    public async throwIfCancelled(jobId: string): Promise<void> {
        if (await this.isCancelled(jobId)) {
            throw new AiJobCancelledError(jobId);
        }
    }

    /** Registers a job that runs in this process. The signal aborts its provider call when the job is cancelled here. */
    public beginRun(jobId: string): AbortSignal {
        const controller = new AbortController();
        this.runs.set(jobId, controller);
        return controller.signal;
    }

    public endRun(jobId: string): void {
        this.runs.delete(jobId);
    }

    /** The queued job of this user and trainer, or null. */
    public async findPendingJob(userId: string, trainerId: string, jobId: string): Promise<PendingJob | null> {
        const job = (await this.readPending(userId)).find((entry) => entry.jobId === jobId);
        return job?.trainerId === trainerId ? job : null;
    }

    public async getRunningJob(userId: string): Promise<RunningJob | null> {
        const raw = await this.redisService.client.get(`${RUNNING_JOB_PREFIX}${userId}`);
        return raw ? (JSON.parse(raw) as RunningJob) : null;
    }

    /**
     * Rough wait in seconds for a queued job: provider calls of the jobs queued before it, plus the calls of running jobs
     * (counted in full), times the mean call time, divided by N. An estimate, not a promise.
     */
    public async estimateWaitSeconds(job: PendingJob): Promise<number> {
        const [pending, running, limits, averageMs] = await Promise.all([
            this.listAllPending(),
            this.listRunningJobs(),
            this.settings.read(),
            this.callLog.recentOkLatencyAverageMs(AI_ESTIMATE_SAMPLE_CALLS),
        ]);

        const pendingAhead = pending.filter((entry) => entry.queuedAt < job.queuedAt);
        const callsAhead = [...pendingAhead, ...running].reduce((sum, entry) => sum + entry.estimatedCalls, 0);
        return Math.ceil((callsAhead * (averageMs ?? AI_ESTIMATE_FALLBACK_CALL_MS)) / 1000 / limits.maxConcurrent);
    }

    /** Pending jobs of all users, each user's in queue order. */
    public async listAllPending(): Promise<PendingJob[]> {
        const users = await this.usersWithJobs();
        const lists = await Promise.all(users.map(async (userId) => this.readPending(userId)));
        return lists.flat();
    }

    /** The running job of every user that has one. */
    public async listRunningJobs(): Promise<RunningJob[]> {
        const users = await this.redisService.client.smembers(RUNNING_KEY);
        const jobs = await Promise.all(users.map(async (userId) => this.getRunningJob(userId)));
        return jobs.filter((job): job is RunningJob => job !== null);
    }

    /**
     * Recovery tick. Frees a running slot whose lock is gone or belongs to another job (its worker died), renews the lock of
     * every queued job so it does not expire while it waits, then admits what the limits allow.
     */
    public async recover(): Promise<void> {
        const runningUsers = await this.redisService.client.smembers(RUNNING_KEY);
        for (const userId of runningUsers) {
            const running = await this.getRunningJob(userId);
            if (!running) {
                await this.releaseSlot(userId, '');
                continue;
            }

            const lock = await this.lockService.getActiveJob({ trainerId: running.trainerId, jobType: running.jobType });
            if (lock?.jobId !== running.jobId) {
                this.logger.warn(`Freeing the running slot of user ${userId}: job ${running.jobId} has no lock`);
                await this.releaseSlot(userId, running.jobId);
            }
        }

        for (const userId of await this.usersWithJobs()) {
            for (const job of await this.readPending(userId)) {
                await this.lockService.renewIfOwned({ trainerId: job.trainerId, jobType: job.jobType, userId }, job.jobId);
            }
        }

        await this.drain();
    }

    /** Hands an admitted job to Bull. If that fails, frees its slot and lock, then rethrows so `drain` can decide who sees it. */
    private async startAdmitted(job: PendingJob): Promise<void> {
        try {
            await this.addToBull(job);
        } catch (error: unknown) {
            // The job never reached Bull: free its slot and lock, so the user can submit again.
            captureSentryException(error);
            this.logger.error(`Could not start AI job ${job.jobId}: ${error instanceof Error ? error.message : String(error)}`);
            await this.freeSlot(job);
            throw error;
        }
        this.notifyTrainer(job, 'running');
    }

    private async addToBull(job: PendingJob): Promise<void> {
        const opts = { jobId: job.jobId };

        switch (job.queueName) {
            case 'audio-evaluation':
                await this.audioEvaluationProducer.queueAudioEvaluation(job.data as AudioEvaluationJobData, opts);
                return;
            case 'multiple-choice-generation':
                await this.multipleChoiceProducer.generateQuestions(job.data as MultipleChoiceGenerationJobData, opts);
                return;
            case 'fill-in-blank-choice-generation':
                await this.fillInBlankChoiceProducer.generateQuestions(job.data as FillInBlankChoiceGenerationJobData, opts);
                return;
            case 'fill-in-blank-evaluation':
                await this.fillInBlankProducer.evaluateAnswers(job.data as FillInBlankEvaluationJobData, opts);
                return;
            case 'dialogue-generation':
                await this.dialogueProducer.generateDialogue(job.data as DialogueGenerationJobData, opts);
                return;
        }
    }

    /** Releases the job's lock (only if it still owns it) and its running slot. Does not admit the next job. */
    /** Tells the user's trainer list that a job queued, started or ended. Called after the state is saved, so it never blocks a job. */
    private notifyTrainer(job: { userId: string; trainerId: string; jobType: string }, state: 'queued' | 'running' | 'stopping' | 'ended'): void {
        this.notifications.emitTrainerJobChanged(job.userId, { trainerId: job.trainerId, jobType: job.jobType, state });
    }

    private async freeSlot(job: JobRef): Promise<void> {
        await this.lockService.releaseIfOwned({ trainerId: job.trainerId, jobType: job.jobType }, job.lockToken);
        await this.releaseSlot(job.userId, job.jobId);
    }

    /** Frees the running slot of a user when it holds `jobId` ('' frees whatever it holds). */
    private async releaseSlot(userId: string, jobId: string): Promise<number> {
        return Number(await this.redisService.client.eval(RELEASE_SCRIPT, 2, READY_KEY, RUNNING_KEY, userId, jobId, RUNNING_JOB_PREFIX, PENDING_PREFIX));
    }

    /** A job cancelled while admitted but not yet started is still waiting in Bull: remove it so it never runs. */
    private async removeWaitingBullJob(queueName: VocabTrainerQueueName, jobId: string): Promise<void> {
        const bullJob = await this.producerFor(queueName).getJob(jobId);
        if (!bullJob) {
            return;
        }

        const state = await bullJob.getState();
        if (state === 'waiting' || state === 'delayed') {
            await bullJob.remove();
        }
    }

    private producerFor(queueName: VocabTrainerQueueName): BaseProducer {
        switch (queueName) {
            case 'audio-evaluation':
                return this.audioEvaluationProducer;
            case 'multiple-choice-generation':
                return this.multipleChoiceProducer;
            case 'fill-in-blank-choice-generation':
                return this.fillInBlankChoiceProducer;
            case 'fill-in-blank-evaluation':
                return this.fillInBlankProducer;
            case 'dialogue-generation':
                return this.dialogueProducer;
        }
    }

    private async readPending(userId: string): Promise<PendingJob[]> {
        const raw = await this.redisService.client.lrange(`${PENDING_PREFIX}${userId}`, 0, -1);
        return raw.map((entry) => JSON.parse(entry) as PendingJob);
    }

    /** Users with a pending job (in `ready`) or a running job. */
    private async usersWithJobs(): Promise<string[]> {
        const [ready, running] = await Promise.all([this.redisService.client.lrange(READY_KEY, 0, -1), this.redisService.client.smembers(RUNNING_KEY)]);
        return [...new Set([...ready, ...running])];
    }
}
