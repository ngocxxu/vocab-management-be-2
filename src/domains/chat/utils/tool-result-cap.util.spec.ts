import { capToolResult } from './tool-result-cap.util';

const LIMIT = 2000;

describe('capToolResult', () => {
    it('returns the JSON unchanged when it fits', () => {
        // Arrange
        const value = { totalItems: 1, related: [{ text: 'สวัสดี' }] };

        // Act
        const text = capToolResult(value, LIMIT);

        // Assert
        expect(text).toBe(JSON.stringify(value));
    });

    it('drops whole items from the longest list and marks the result as truncated', () => {
        // Arrange
        const items = Array.from({ length: 30 }, (_item, index) => ({ id: `item-${index}`, text: 'ก'.repeat(80) }));
        const value = { totalItems: 30, sessions: items };

        // Act
        const text = capToolResult(value, LIMIT);

        // Assert
        expect(text.length).toBeLessThanOrEqual(LIMIT);
        const parsed = JSON.parse(text) as { totalItems: number; sessions: unknown[]; truncated: boolean };
        expect(parsed.truncated).toBe(true);
        expect(parsed.totalItems).toBe(30);
        expect(parsed.sessions.length).toBeGreaterThan(0);
        expect(parsed.sessions.length).toBeLessThan(30);
        expect(parsed.sessions).toEqual(items.slice(0, parsed.sessions.length));
    });

    it('wraps a top-level array under items before trimming it', () => {
        // Arrange
        const value = Array.from({ length: 30 }, (_item, index) => ({ id: `row-${index}`, text: 'x'.repeat(100) }));

        // Act
        const parsed = JSON.parse(capToolResult(value, LIMIT)) as { items: unknown[]; truncated: boolean };

        // Assert
        expect(parsed.truncated).toBe(true);
        expect(parsed.items).toEqual(value.slice(0, parsed.items.length));
    });

    it('falls back to a valid JSON preview when there is no list to trim', () => {
        // Arrange
        const value = { explanation: 'ก'.repeat(3000) };

        // Act
        const text = capToolResult(value, LIMIT);

        // Assert
        expect(text.length).toBeLessThanOrEqual(LIMIT);
        const parsed = JSON.parse(text) as { truncated: boolean; preview: string };
        expect(parsed.truncated).toBe(true);
        expect(JSON.stringify(value).startsWith(parsed.preview)).toBe(true);
    });
});
