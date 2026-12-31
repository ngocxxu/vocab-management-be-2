import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { FILL_IN_BLANK_DIRECTIONS, FillInBlankDirection } from '../utils/classic-settings.schema';

/**
 * Body of PUT /classic-settings. Send `direction`. The old key `fillInBlankDirection` is still accepted so that an older
 * frontend keeps saving during a deploy. At least one of the two must be sent (the controller checks this).
 */
export class UpdateClassicSettingsInput {
    @ApiProperty({
        enum: FILL_IN_BLANK_DIRECTIONS,
        required: false,
        description: 'How the Classic questions are asked: SOURCE_TO_TARGET, TARGET_TO_SOURCE, or MIXED (random per question)',
        example: 'MIXED',
    })
    @IsOptional()
    @IsIn(FILL_IN_BLANK_DIRECTIONS)
    public direction?: FillInBlankDirection;

    /** @deprecated Use `direction`. Accepted only for clients that still send the old name. */
    @ApiProperty({
        enum: FILL_IN_BLANK_DIRECTIONS,
        required: false,
        deprecated: true,
        description: 'Old name of `direction`. Kept for older clients; send `direction` instead.',
    })
    @IsOptional()
    @IsIn(FILL_IN_BLANK_DIRECTIONS)
    public fillInBlankDirection?: FillInBlankDirection;
}
