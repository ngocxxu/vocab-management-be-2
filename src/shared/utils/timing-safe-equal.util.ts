import { timingSafeEqual } from 'crypto';

/**
 * Compares two strings in constant time, so the response time does not reveal
 * how many leading characters match. The length check runs first: the length
 * of a secret is not treated as secret, only its value is.
 */
export function constantTimeEquals(actual: string, expected: string): boolean {
    const actualBuffer = Buffer.from(actual, 'utf8');
    const expectedBuffer = Buffer.from(expected, 'utf8');

    return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}
