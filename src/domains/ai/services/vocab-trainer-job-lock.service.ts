import { LoggerService, RedisKeyManager, RedisPrefix, RedisService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS, VocabTrainerQueueName } from '../constants/vocab-trainer-job.constants';
import { AcquireResult, ActiveJobResponse, ActiveVocabTrainerJob, VocabTrainerJobType } from '../dto/active-vocab-trainer-job.dto';

/** The lock of one trainer and one job type. A job of another trainer or type never shares it. */
export interface TrainerJobScope {
    trainerId: string;
    jobType: VocabTrainerJobType;
    /** The job's user. Only the ownership check uses it, to honour a lock queued before the trainer-keyed lock existed. */
    userId?: string;
}

/** The job types that exist, one per AI queue. Used to find every lock of a trainer. */
const TRAINER_JOB_TYPES: readonly VocabTrainerJobType[] = ['multiple-choice', 'fill-in-blank-choice', 'fill-in-blank', 'audio', 'audio-dialogue'];

@Injectable()
export class VocabTrainerJobLockService {
    private static readonly ACQUIRE_SCRIPT = `
local existing = redis.call("GET", KEYS[1])
if existing then
  return existing
end
redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
return "OK"
`;

    private static readonly RELEASE_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if not current then
  return -1
end
local data = cjson.decode(current)
if data["lockToken"] ~= ARGV[1] then
  return 0
end
return redis.call("DEL", KEYS[1])
`;

    // ARGV: lockToken, ttl, attempt, progress JSON ('' when not sent).
    private static readonly REFRESH_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if not current then
  return 0
end
local data = cjson.decode(current)
if data["lockToken"] ~= ARGV[1] then
  return 0
end
data["attempt"] = tonumber(ARGV[3])
if ARGV[4] ~= "" then
  data["progress"] = cjson.decode(ARGV[4])
end
redis.call("SET", KEYS[1], cjson.encode(data), "EX", ARGV[2])
return 1
`;

    public constructor(
        private readonly redisService: RedisService,
        private readonly logger: LoggerService,
    ) {}

    /** Takes the lock of trainer + type. When it is already held, returns the held job (the caller re-attaches to it). */
    public async acquireOrGetActive(userId: string, trainerId: string, queueName: VocabTrainerQueueName, jobType: VocabTrainerJobType, jobId: string): Promise<AcquireResult> {
        const job: ActiveVocabTrainerJob = {
            jobId,
            lockToken: randomUUID(),
            queueName,
            trainerId,
            jobType,
            userId,
            createdAt: new Date().toISOString(),
            attempt: 0,
        };

        const result = await this.redisService.client.eval(
            VocabTrainerJobLockService.ACQUIRE_SCRIPT,
            1,
            this.getLockKey({ trainerId, jobType }),
            JSON.stringify(job),
            String(VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS),
        );

        if (result === 'OK') {
            return { acquired: true, job };
        }

        return { acquired: false, activeJob: this.parseJob(result) };
    }

    public async getActiveJob(scope: TrainerJobScope): Promise<ActiveVocabTrainerJob | null> {
        const current = await this.redisService.client.get(this.getLockKey(scope));
        return current ? this.parseJob(current) : null;
    }

    /** Every job that holds a lock on this trainer (one per job type at most). */
    public async getActiveJobsForTrainer(trainerId: string): Promise<ActiveVocabTrainerJob[]> {
        const raw = await this.redisService.client.mget(...TRAINER_JOB_TYPES.map((jobType) => this.getLockKey({ trainerId, jobType })));
        return raw.filter((value): value is string => typeof value === 'string').map((value) => this.parseJob(value));
    }

    public async isOwner(scope: TrainerJobScope, jobId: string, lockToken: string): Promise<boolean> {
        const current = await this.getActiveJob(scope);
        if (current) {
            return current.jobId === jobId && current.lockToken === lockToken;
        }
        return this.isLegacyOwner(scope, jobId, lockToken);
    }

    /** Renews the lock and records the attempt and, for generation, the batch progress. */
    public async refreshLock(scope: TrainerJobScope, lockToken: string, attempt: number, progress?: { done: number; total: number }): Promise<boolean> {
        const args = [String(VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS), String(attempt), progress ? JSON.stringify(progress) : ''];
        const refreshed = await this.redisService.client.eval(VocabTrainerJobLockService.REFRESH_SCRIPT, 1, this.getLockKey(scope), lockToken, ...args);
        if (Number(refreshed) === 1) {
            return true;
        }
        if (!scope.userId) {
            return false;
        }
        // A job queued before the switch holds the user's lock. Its token identifies the job, so the same script renews that lock.
        const legacy = await this.redisService.client.eval(VocabTrainerJobLockService.REFRESH_SCRIPT, 1, this.getLegacyLockKey(scope.userId), lockToken, ...args);
        return Number(legacy) === 1;
    }

    /** Renews the lock of a job that waits in the queue, so the lock does not expire while the job waits. */
    public async renewIfOwned(scope: TrainerJobScope, jobId: string): Promise<boolean> {
        const current = await this.getActiveJob(scope);
        if (current) {
            return current.jobId === jobId && (await this.redisService.client.expire(this.getLockKey(scope), VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS)) === 1;
        }
        if (!scope.userId) {
            return false;
        }
        const legacy = await this.getLegacyJob(scope.userId);
        if (!this.isSameJob(legacy, scope, jobId)) {
            return false;
        }
        return (await this.redisService.client.expire(this.getLegacyLockKey(scope.userId), VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS)) === 1;
    }

    public async releaseIfOwned(scope: TrainerJobScope, lockToken: string): Promise<boolean> {
        const result = await this.redisService.client.eval(VocabTrainerJobLockService.RELEASE_SCRIPT, 1, this.getLockKey(scope), lockToken);
        return Number(result) === 1 || Number(result) === -1;
    }

    public toResponse(job: ActiveVocabTrainerJob): ActiveJobResponse {
        return {
            jobId: job.jobId,
            queueName: job.queueName,
            trainerId: job.trainerId,
            jobType: job.jobType,
            createdAt: job.createdAt,
        };
    }

    private getLockKey({ trainerId, jobType }: TrainerJobScope): string {
        return RedisKeyManager.generateKey(RedisPrefix.LOCK, 'vocab-trainer', 'trainer', trainerId, jobType);
    }

    /** The key used before the lock moved to trainer + type. Read only, by isLegacyOwner. */
    private getLegacyLockKey(userId: string): string {
        return RedisKeyManager.generateKey(RedisPrefix.LOCK, 'vocab-trainer', 'user', userId);
    }

    /**
     * A job queued before the lock moved from user to trainer + type still holds the user's lock. Its ownership check
     * honours that lock, so it is not discarded as stale during a deploy. Remove once the old queue has drained.
     */
    private async isLegacyOwner(scope: TrainerJobScope, jobId: string, lockToken: string): Promise<boolean> {
        if (!scope.userId) {
            return false;
        }
        const legacy = await this.getLegacyJob(scope.userId);
        return this.isSameJob(legacy, scope, jobId) && legacy?.lockToken === lockToken;
    }

    private async getLegacyJob(userId: string): Promise<ActiveVocabTrainerJob | null> {
        const raw = await this.redisService.client.get(this.getLegacyLockKey(userId));
        return raw ? this.parseJob(raw) : null;
    }

    private isSameJob(job: ActiveVocabTrainerJob | null, scope: TrainerJobScope, jobId: string): boolean {
        return job?.jobId === jobId && job.trainerId === scope.trainerId && job.jobType === scope.jobType;
    }

    private parseJob(raw: unknown): ActiveVocabTrainerJob {
        if (typeof raw !== 'string') {
            this.logger.error(`Invalid active vocab trainer job payload: ${String(raw)}`);
            throw new Error('Invalid active vocab trainer job payload');
        }

        return JSON.parse(raw) as ActiveVocabTrainerJob;
    }
}
