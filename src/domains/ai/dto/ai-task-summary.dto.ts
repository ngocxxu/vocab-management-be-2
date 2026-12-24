import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { AI_CALL_LOG } from '../constants/ai-call-log.constant';

export class AiTaskSummaryQueryInput {
    @ApiPropertyOptional({
        description: 'Length of the usage window in days',
        minimum: 1,
        maximum: AI_CALL_LOG.MAX_SUMMARY_DAYS,
        default: AI_CALL_LOG.DEFAULT_SUMMARY_DAYS,
    })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(AI_CALL_LOG.MAX_SUMMARY_DAYS)
    public readonly days?: number;
}
