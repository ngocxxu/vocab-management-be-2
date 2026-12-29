import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { VocabTrainerAttempt } from '@prisma/client';

/** The grading state of a learner's latest fill-in-blank submit, as an admin sees it (#67). */
export class AdminGradingStateDto {
    @ApiProperty({ description: 'The trainer of the submit' })
    public trainerId: string;

    @ApiProperty({ description: 'The submit time the grading belongs to' })
    public submittedAt: Date;

    @ApiProperty({ description: "'grading' | 'graded' | 'grading_failed'" })
    public gradingStatus: string;

    @ApiProperty({ type: Date, nullable: true, description: 'When an admin flagged the result. Null when it is not flagged' })
    public flaggedAt: Date | null;

    @ApiProperty({ type: String, nullable: true, description: 'The admin reason for the flag' })
    public flagReason: string | null;

    @ApiProperty({ type: String, nullable: true, description: 'The admin who flagged the result' })
    public flaggedByUserId: string | null;

    @ApiProperty({ type: Date, nullable: true, description: 'When the admin regrade of this flag started. Null when not regraded, or when it failed' })
    public adminRegradedAt: Date | null;

    @ApiPropertyOptional({ description: 'The regrade job, when this call started one' })
    public jobId?: string;

    public constructor(
        attempt: Pick<
            VocabTrainerAttempt,
            'trainerId' | 'submittedAt' | 'gradingStatus' | 'gradingFlaggedAt' | 'gradingFlagReason' | 'gradingFlaggedByUserId' | 'gradingAdminRegradedAt'
        >,
        jobId?: string,
    ) {
        this.trainerId = attempt.trainerId;
        this.submittedAt = attempt.submittedAt;
        this.gradingStatus = attempt.gradingStatus;
        this.flaggedAt = attempt.gradingFlaggedAt;
        this.flagReason = attempt.gradingFlagReason;
        this.flaggedByUserId = attempt.gradingFlaggedByUserId;
        this.adminRegradedAt = attempt.gradingAdminRegradedAt;
        this.jobId = jobId;
    }
}
