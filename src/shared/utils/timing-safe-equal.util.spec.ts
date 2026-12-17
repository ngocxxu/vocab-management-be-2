import { constantTimeEquals } from './timing-safe-equal.util';

describe('constantTimeEquals', () => {
    it('returns true when both strings are identical', () => {
        // Arrange
        const actual = 'Bearer abc123';
        const expected = 'Bearer abc123';

        // Act
        const result = constantTimeEquals(actual, expected);

        // Assert
        expect(result).toBe(true);
    });

    it('returns false when the strings have the same length but differ', () => {
        // Arrange
        const actual = 'Bearer abc124';
        const expected = 'Bearer abc123';

        // Act
        const result = constantTimeEquals(actual, expected);

        // Assert
        expect(result).toBe(false);
    });

    it('returns false when the strings have different lengths', () => {
        // Arrange
        const actual = 'Bearer abc';
        const expected = 'Bearer abc123';

        // Act
        const result = constantTimeEquals(actual, expected);

        // Assert
        expect(result).toBe(false);
    });

    it('returns false when the actual value is empty and the expected value is not', () => {
        // Arrange
        const actual = '';
        const expected = 'Bearer abc123';

        // Act
        const result = constantTimeEquals(actual, expected);

        // Assert
        expect(result).toBe(false);
    });
});
