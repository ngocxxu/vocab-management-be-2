import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const EXAM_JOB_STATUSES = ['queued', 'evaluating', 'generating', 'stopping', 'completed', 'failed', 'unknown'] as const;

export type ExamJobStatus = (typeof EXAM_JOB_STATUSES)[number];

export const EXAM_JOB_CANCEL_OUTCOMES = ['queued', 'running', 'unknown'] as const;

export type ExamJobCancelOutcome = (typeof EXAM_JOB_CANCEL_OUTCOMES)[number];

export class ExamJobCancelDto {
    @ApiProperty({
        enum: EXAM_JOB_CANCEL_OUTCOMES,
        description: '`queued`: the job was removed before it ran. `running`: the job was stopped. `unknown`: no such job of this user and trainer (it may have finished).',
    })
    public outcome: ExamJobCancelOutcome;

    public constructor(init: ExamJobCancelDto) {
        Object.assign(this, init);
    }
}

export class ExamJobStatusDto {
    @ApiProperty({ description: 'Job ID returned when the exam was submitted or generated' })
    public jobId: string;

    @ApiProperty({
        enum: EXAM_JOB_STATUSES,
        description: 'Same vocabulary as the *-progress socket events. `unknown` means the job is gone (expired) or does not belong to the caller.',
    })
    public status: ExamJobStatus;

    @ApiPropertyOptional({ description: 'Same payload the `completed` socket event carries (results, questions, transcript...)', type: Object })
    public data?: object;

    @ApiPropertyOptional({ description: 'Failure reason when status is `failed`' })
    public error?: string;

    @ApiPropertyOptional({ description: 'Batches done and total, while a generation runs', type: Object })
    public progress?: { done: number; total: number };

    @ApiPropertyOptional({ description: 'Rough wait in seconds, when status is `queued`. An estimate, not a promise.' })
    public estimateSeconds?: number;

    public constructor(init: ExamJobStatusDto) {
        Object.assign(this, init);
    }
}
