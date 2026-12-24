import { parseAiTaskOverride } from './ai-task-override.util';

describe('parseAiTaskOverride', () => {
    it('reads a complete override and trims the model id', () => {
        expect(parseAiTaskOverride({ provider: 'groq', model: ' llama-3.3-70b-versatile ' })).toEqual({
            provider: 'groq',
            model: 'llama-3.3-70b-versatile',
        });
    });

    it('rejects a provider outside the list', () => {
        expect(parseAiTaskOverride({ provider: 'openai', model: 'gpt-4o' })).toBeUndefined();
    });

    it('rejects a blank model id', () => {
        expect(parseAiTaskOverride({ provider: 'groq', model: '   ' })).toBeUndefined();
    });

    it('rejects a missing model id', () => {
        expect(parseAiTaskOverride({ provider: 'groq' })).toBeUndefined();
    });

    it.each([[null], ['groq'], [['groq', 'x']]])('rejects a value that is not an object: %p', (value) => {
        expect(parseAiTaskOverride(value)).toBeUndefined();
    });
});
