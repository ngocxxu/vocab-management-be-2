import axios from 'axios';
import { externalBreakerOptions, isClientError, requestSignal } from './circuit-breaker.util';

describe('requestSignal', () => {
    it('aborts once the timeout has passed', async () => {
        // Arrange
        const signal = requestSignal(10);

        // Act
        await new Promise((resolve) => setTimeout(resolve, 50));

        // Assert
        expect(signal.aborted).toBe(true);
    });

    it('aborts at once when the caller cancels, before the timeout', () => {
        // Arrange
        const caller = new AbortController();
        const signal = requestSignal(60_000, caller.signal);

        // Act
        caller.abort();

        // Assert
        expect(signal.aborted).toBe(true);
    });
});

describe('isClientError', () => {
    it('returns true for a 404 response', () => {
        // Arrange
        const error = { response: { status: 404 } };

        // Act
        const result = isClientError(error);

        // Assert
        expect(result).toBe(true);
    });

    it('returns false for a 429 rate-limit response', () => {
        // Arrange
        const error = { response: { status: 429 } };

        // Act
        const result = isClientError(error);

        // Assert
        expect(result).toBe(false);
    });

    it('returns false for a 500 server error', () => {
        // Arrange
        const error = { response: { status: 500 } };

        // Act
        const result = isClientError(error);

        // Assert
        expect(result).toBe(false);
    });
});

describe('externalBreakerOptions errorFilter', () => {
    const filter = externalBreakerOptions(1_000).errorFilter as (error: unknown) => boolean;

    it('does not count a cancelled request as a provider failure', () => {
        // Arrange
        const cancelled = new axios.Cancel('canceled by user');

        // Act
        const shouldIgnore = filter(cancelled);

        // Assert
        expect(shouldIgnore).toBe(true);
    });

    it('counts a server error as a provider failure', () => {
        // Arrange
        const serverError = Object.assign(new Error('upstream down'), { response: { status: 503 } });

        // Act
        const shouldIgnore = filter(serverError);

        // Assert
        expect(shouldIgnore).toBe(false);
    });
});
