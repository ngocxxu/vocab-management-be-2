import axios from 'axios';
import { abortedCallStatus, classifyAiCallError } from './ai-call-status.util';
import { AiCallTimeoutError } from './ai-job.util';

const abortedWith = (reason: unknown): AbortSignal => {
    const controller = new AbortController();
    controller.abort(reason);
    return controller.signal;
};

describe('abortedCallStatus', () => {
    it('is TIMEOUT when the deadline fired', () => {
        expect(abortedCallStatus(abortedWith(new AiCallTimeoutError('Gemini call', 1000)))).toBe('TIMEOUT');
    });

    it('is CANCELLED when the caller cancelled', () => {
        expect(abortedCallStatus(abortedWith(new Error('user left')))).toBe('CANCELLED');
    });
});

describe('classifyAiCallError', () => {
    it('reads an aborted signal before it reads the error', () => {
        const signal = abortedWith(new AiCallTimeoutError('Gemini call', 1000));

        expect(classifyAiCallError(new Error('anything'), signal)).toBe('TIMEOUT');
    });

    it('maps our own timeout error to TIMEOUT', () => {
        expect(classifyAiCallError(new AiCallTimeoutError('Gemini call', 1000))).toBe('TIMEOUT');
    });

    it('maps an axios cancel from the provider cap to TIMEOUT', () => {
        expect(classifyAiCallError(new axios.CanceledError('canceled'))).toBe('TIMEOUT');
    });

    it('maps a fetch-layer TimeoutError to TIMEOUT', () => {
        expect(classifyAiCallError(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))).toBe('TIMEOUT');
    });

    it('maps a Gemini abort, by its fixed SDK message prefix, to TIMEOUT', () => {
        expect(classifyAiCallError(new Error('[GoogleGenerativeAI Error]: Request aborted when fetching'))).toBe('TIMEOUT');
    });

    it('maps an open circuit breaker to REJECTED', () => {
        expect(classifyAiCallError(Object.assign(new Error('Breaker is open'), { code: 'EOPENBREAKER' }))).toBe('REJECTED');
    });

    it('maps a rate limit to REJECTED', () => {
        expect(classifyAiCallError(new Error('[429 Too Many Requests] slow down'))).toBe('REJECTED');
    });

    it('maps any other failure to ERROR', () => {
        expect(classifyAiCallError(new Error('bad json'))).toBe('ERROR');
    });
});
