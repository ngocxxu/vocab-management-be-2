import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class FlagGradingInput {
    @ApiProperty({ description: 'Why the grading is wrong (max 500 characters)', example: 'The answer key is wrong' })
    @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    public reason: string;
}
