import { ApiProperty } from '@nestjs/swagger';

/** A question as the client sees it. The correct answer is not sent: the server grades against its stored key. */
export class FillInBlankChoiceQuestionDto {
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
        this.type = entity.type;
        this.content = entity.content;
        this.options = entity.options;
    }
}
