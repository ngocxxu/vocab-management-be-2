import { BadRequestException } from '@nestjs/common';

export class EmbeddingModelBadRequestException extends BadRequestException {
    public constructor(reason: string) {
        super(reason);
    }
}
