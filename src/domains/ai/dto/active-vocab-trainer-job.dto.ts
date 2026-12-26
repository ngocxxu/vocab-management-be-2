import type { VocabTrainerQueueName } from '../constants/vocab-trainer-job.constants';

export type VocabTrainerJobType = 'multiple-choice' | 'fill-in-blank-choice' | 'fill-in-blank' | 'audio' | 'audio-dialogue';

export interface ActiveVocabTrainerJob {
    jobId: string;
    lockToken: string;
    queueName: VocabTrainerQueueName;
    trainerId: string;
    jobType: VocabTrainerJobType;
    userId: string;
    createdAt: string;
    attempt: number;
    /** Batches done and total, set by a generation job while it runs. */
    progress?: { done: number; total: number };
}

/**
 * What a trainer row shows about its AI job (B10). `estimateSeconds` only when queued; `progress` only when running.
 * `failed` when the last generation failed for good and no job was submitted since.
 */
export interface TrainerQueueState {
    state: 'queued' | 'running' | 'stopping' | 'failed';
    estimateSeconds?: number;
    progress?: { done: number; total: number };
}

export interface ActiveJobResponse {
    jobId: string;
    queueName: VocabTrainerQueueName;
    trainerId: string;
    jobType: VocabTrainerJobType;
    createdAt: string;
}

export type AcquireResult = { acquired: true; job: ActiveVocabTrainerJob } | { acquired: false; activeJob: ActiveVocabTrainerJob };
