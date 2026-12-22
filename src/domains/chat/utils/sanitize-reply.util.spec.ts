import { sanitizeReplyText } from './sanitize-reply.util';

describe('sanitizeReplyText', () => {
    it('removes an id together with its label and brackets', () => {
        // Arrange
        const text = 'Folder "Travel" (ID: cmu59y103000413rio3j275ri). It has 3 words.';

        // Act & Assert
        expect(sanitizeReplyText(text)).toBe('Folder "Travel". It has 3 words.');
    });

    it('removes a bare id and keeps the words around it', () => {
        // Act & Assert
        expect(sanitizeReplyText('Found it: cmu59y103000413rio3j275ri')).toBe('Found it:');
        expect(sanitizeReplyText('vocab cmu59y103000413rio3j275ri is new')).toBe('vocab is new');
    });

    it('keeps ordinary words and tokens of the wrong length', () => {
        // Arrange
        const text = `Cabbage is a vegetable. c${'a'.repeat(23)} c${'a'.repeat(25)}`;

        // Act & Assert
        expect(sanitizeReplyText(text)).toBe(text);
    });

    it('trims the result and returns an empty string for blank input', () => {
        // Act & Assert
        expect(sanitizeReplyText('  Done.  \n')).toBe('Done.');
        expect(sanitizeReplyText('  \n ')).toBe('');
    });
});
