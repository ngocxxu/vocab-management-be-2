import { ConflictException } from '@nestjs/common';

export class EmbeddingModelConflictException extends ConflictException {
    public constructor() {
        super('The embedding model setting changed while you were saving. Reload the page and try again.');
    }
}
