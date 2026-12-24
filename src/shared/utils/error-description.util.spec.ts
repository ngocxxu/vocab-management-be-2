import { describeError } from './error-description.util';

describe('describeError', () => {
    it('returns the class name of an Error', () => {
        expect(describeError(new TypeError('boom'))).toBe('TypeError');
    });

    it('adds the error code when there is one', () => {
        const error = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });

        expect(describeError(error)).toBe('Error(ECONNREFUSED)');
    });

    it('never includes the message', () => {
        expect(describeError(new Error('a student answer'))).not.toContain('student');
    });

    it('returns a fixed label for values that are not Errors', () => {
        expect(describeError('boom')).toBe('unknown error');
        expect(describeError(undefined)).toBe('unknown error');
    });
});
