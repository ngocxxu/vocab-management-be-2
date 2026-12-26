import { ApiProperty } from '@nestjs/swagger';

export class FillInBlankChoiceQuestionDto {
    @ApiProperty({ description: 'Correct answer', example: 'Xin chào' })
    public correctAnswer: string;

    @ApiProperty({ description: 'Type of question', enum: ['textSource', 'textTarget'] })
    public type: 'textSource' | 'textTarget';

    @ApiProperty({
        description: 'Question content with blank',
        example: 'Choose the meaning of "Hello"',
    })
    public content: string;

    @ApiProperty({
        description: 'Answer options shown to the user',
        type: 'array',
        items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } } },
    })
    public options: Array<{ label: string; value: string }>;

    public constructor(entity: FillInBlankChoiceQuestionDto) {
        this.correctAnswer = entity.correctAnswer;
        this.type = entity.type;
        this.content = entity.content;
        this.options = entity.options;
    }
}
