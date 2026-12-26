import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { QuestionType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsEnum, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min, MaxLength, ValidateIf, ValidateNested } from 'class-validator';

export class WordTestSelectItem {
    /** Ignored for scoring: the server grades against its stored answer key. Optional so clients may omit it. */
    @ApiPropertyOptional({ description: 'Ignored. The server grades against its stored answer key.' })
    @IsOptional()
    @IsString()
    public systemSelected?: string;

    @ApiProperty()
    @IsString()
    @IsNotEmpty()
    public userSelected: string;
}

export class WordTestBlankItem {
    @ApiProperty()
    @IsString()
    @IsNotEmpty()
    public userAnswer: string;

    /** Ignored for grading: the server grades against its stored correct answer. Optional so clients may omit it. */
    @ApiPropertyOptional({ description: 'Ignored. The server grades against its stored correct answer.' })
    @IsOptional()
    @IsString()
    public systemAnswer?: string;

    @ApiPropertyOptional({
        description: 'Question text, for display on the result page only. Never graded. Trimmed, max 500 characters.',
        maxLength: 500,
        nullable: true,
    })
    @IsOptional()
    @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
    @IsString()
    @MaxLength(500)
    public content?: string;
}

export class SubmitExamInput {
    @ApiProperty({ description: 'Type of questions for this trainer', example: QuestionType.MULTIPLE_CHOICE, enum: QuestionType })
    @IsEnum(QuestionType)
    public questionType: QuestionType;

    @ApiProperty({ description: 'Count time', example: 300, required: false })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(0)
    public countTime?: number;
}

export class SubmitExamBodyInput extends SubmitExamInput {
    @ApiPropertyOptional({
        description: 'IDs of vocabs which user choose to exam (multiple choice)',
        type: [WordTestSelectItem],
    })
    @ValidateIf((o: SubmitExamBodyInput) => o.questionType === QuestionType.MULTIPLE_CHOICE || o.questionType === QuestionType.FILL_IN_BLANK_CHOICE)
    @IsArray()
    @ArrayNotEmpty()
    @ValidateNested({ each: true })
    @Type(() => WordTestSelectItem)
    public wordTestSelects?: WordTestSelectItem[];

    @ApiPropertyOptional({
        description: 'User answers for fill-in-blank questions',
        type: [WordTestBlankItem],
    })
    @ValidateIf((o: SubmitExamBodyInput) => o.questionType === QuestionType.FILL_IN_THE_BLANK)
    @IsArray()
    @ArrayNotEmpty()
    @ValidateNested({ each: true })
    @Type(() => WordTestBlankItem)
    public wordTestInputs?: WordTestBlankItem[];

    @ApiPropertyOptional({ description: 'Cloudinary fileId (publicId)', required: false })
    @ValidateIf((o: SubmitExamBodyInput) => o.questionType === QuestionType.TRANSLATION_AUDIO)
    @IsString()
    @IsNotEmpty()
    public fileId?: string;

    @ApiPropertyOptional({ description: 'Target style (optional)', required: false })
    @ValidateIf((o: SubmitExamBodyInput) => o.questionType === QuestionType.TRANSLATION_AUDIO)
    @IsOptional()
    @IsIn(['formal', 'informal'])
    public targetStyle?: 'formal' | 'informal';

    @ApiPropertyOptional({ description: 'Target audience (optional)', required: false })
    @ValidateIf((o: SubmitExamBodyInput) => o.questionType === QuestionType.TRANSLATION_AUDIO)
    @IsOptional()
    @IsString()
    public targetAudience?: string;
}
