import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class UpdateEmbeddingModelInput {
    @ApiProperty({ description: 'Registry key of the model to build, e.g. gemini-embedding-001-768', example: 'gemini-embedding-001-768' })
    @IsString()
    @IsNotEmpty()
    public readonly target!: string;
}
