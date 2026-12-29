import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { FILL_IN_BLANK_DIRECTIONS, FillInBlankDirection } from '../utils/classic-settings.schema';

/** Body of PUT /classic-settings. The global ValidationPipe rejects any direction that is not one of the three values. */
export class UpdateClassicSettingsInput {
    @ApiProperty({
        enum: FILL_IN_BLANK_DIRECTIONS,
        description: 'How the fill-in-the-blank questions of a Classic exam are asked: SOURCE_TO_TARGET, TARGET_TO_SOURCE, or MIXED (random per question)',
        example: 'MIXED',
    })
    @IsIn(FILL_IN_BLANK_DIRECTIONS)
    public fillInBlankDirection: FillInBlankDirection;
}
