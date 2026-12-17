import { ForbiddenException } from '@nestjs/common';
import { VocabEmbeddingWorkerService } from '../services/vocab-embedding-worker.service';
import { CdcWebhookController } from './cdc-webhook.controller';

describe('CdcWebhookController', () => {
    const originalToken = process.env.CDC_WEBHOOK_TOKEN;
    let requestWake: jest.Mock;
    let controller: CdcWebhookController;

    beforeEach(() => {
        process.env.CDC_WEBHOOK_TOKEN = 'cdc-secret-token';
        requestWake = jest.fn();
        controller = new CdcWebhookController({ requestWake } as unknown as VocabEmbeddingWorkerService);
    });

    afterEach(() => {
        if (originalToken === undefined) {
            delete process.env.CDC_WEBHOOK_TOKEN;
        } else {
            process.env.CDC_WEBHOOK_TOKEN = originalToken;
        }
    });

    it('wakes the worker when the bearer token matches CDC_WEBHOOK_TOKEN', () => {
        // Arrange
        const authorization = 'Bearer cdc-secret-token';

        // Act
        const response = controller.vocabChanged(authorization);

        // Assert
        expect(response).toEqual({ ok: true });
        expect(requestWake).toHaveBeenCalledTimes(1);
    });

    it('refuses a token of the same length that does not match', () => {
        // Arrange
        const authorization = 'Bearer cdc-secret-tokeX';

        // Act / Assert
        expect(() => controller.vocabChanged(authorization)).toThrow(ForbiddenException);
        expect(requestWake).not.toHaveBeenCalled();
    });

    it('refuses a token of a different length', () => {
        // Arrange
        const authorization = 'Bearer cdc';

        // Act / Assert
        expect(() => controller.vocabChanged(authorization)).toThrow(ForbiddenException);
        expect(requestWake).not.toHaveBeenCalled();
    });

    it('refuses a request with no authorization header', () => {
        // Act / Assert
        expect(() => controller.vocabChanged(undefined)).toThrow(ForbiddenException);
        expect(requestWake).not.toHaveBeenCalled();
    });

    it('refuses every request when CDC_WEBHOOK_TOKEN is unset, including a literal "Bearer undefined"', () => {
        // Arrange
        delete process.env.CDC_WEBHOOK_TOKEN;

        // Act / Assert
        expect(() => controller.vocabChanged('Bearer undefined')).toThrow(ForbiddenException);
        expect(requestWake).not.toHaveBeenCalled();
    });
});
