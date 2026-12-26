import { AI_TASK, AI_TASK_CONFIG_PREFIX } from '@/domains/ai/constants/ai-task.constant';
import { HttpException } from '@nestjs/common';
import { ConfigPipe } from './config.pipe';

const AI_PROVIDER_KEYS = ['ai.provider', 'ai.audio.provider', 'ai.chat.provider'];
const AI_MODEL_KEYS = ['ai.model', 'ai.audio.model', 'ai.chat.model'];

const createPipe = (key: string) => new ConfigPipe({ params: { key } });

describe('ConfigPipe AI provider keys', () => {
    it.each(AI_PROVIDER_KEYS)('%s accepts an allowed provider', (key) => {
        expect(createPipe(key).transform({ value: 'gemini' })).toEqual({ value: 'gemini' });
    });

    it.each(AI_PROVIDER_KEYS)('%s accepts cloudflare', (key) => {
        expect(createPipe(key).transform({ value: 'cloudflare' })).toEqual({ value: 'cloudflare' });
    });

    it.each(AI_PROVIDER_KEYS)('%s rejects a provider name outside the list', (key) => {
        expect(() => createPipe(key).transform({ value: 'OpenAI' })).toThrow(HttpException);
    });
});

describe('ConfigPipe AI model keys', () => {
    it.each(AI_MODEL_KEYS)('%s accepts a model id string', (key) => {
        expect(createPipe(key).transform({ value: '@cf/qwen/qwen3-30b-a3b-fp8' })).toEqual({ value: '@cf/qwen/qwen3-30b-a3b-fp8' });
    });

    it.each(AI_MODEL_KEYS)('%s rejects a non-string', (key) => {
        expect(() => createPipe(key).transform({ value: 42 })).toThrow(HttpException);
    });
});

describe('ConfigPipe AI dispatcher limits (B12)', () => {
    const LIMIT_RULES: Array<[string, number, number]> = [
        ['ai.jobs.maxRunning', 1, 20],
        ['ai.calls.maxConcurrent', 1, 50],
        ['ai.calls.maxPerMinute', 1, 600],
    ];

    it.each(LIMIT_RULES)('%s accepts the bounds of its range', (key, min, max) => {
        expect(createPipe(key).transform({ value: min })).toEqual({ value: min });
        expect(createPipe(key).transform({ value: max })).toEqual({ value: max });
    });

    it.each(LIMIT_RULES)('%s rejects a value above its range', (key, _min, max) => {
        expect(() => createPipe(key).transform({ value: max + 1 })).toThrow(HttpException);
    });

    it.each(LIMIT_RULES)('%s rejects a value below its range', (key, min) => {
        expect(() => createPipe(key).transform({ value: min - 1 })).toThrow(HttpException);
    });

    it.each(LIMIT_RULES)('%s rejects a fraction', (key) => {
        expect(() => createPipe(key).transform({ value: 2.5 })).toThrow(HttpException);
    });

    it.each(LIMIT_RULES)('%s rejects a non-number', (key) => {
        expect(() => createPipe(key).transform({ value: 'four' })).toThrow(HttpException);
    });
});

describe('ConfigPipe AI task keys', () => {
    const taskKey = (task: string): string => `${AI_TASK_CONFIG_PREFIX}${task}`;

    it('accepts a provider and a model for a known task', () => {
        const value = { provider: 'groq', model: 'llama-3.3-70b-versatile' };

        expect(createPipe(taskKey(AI_TASK.TRANSLATION_EVALUATION)).transform({ value })).toEqual({ value });
    });

    it('rejects a task name that is not known', () => {
        expect(() => createPipe(taskKey('not-a-task')).transform({ value: { provider: 'groq', model: 'llama-3.3-70b-versatile' } })).toThrow(HttpException);
    });

    it('rejects a provider outside the list', () => {
        expect(() => createPipe(taskKey(AI_TASK.CHAT)).transform({ value: { provider: 'openai', model: 'gpt-4o' } })).toThrow(HttpException);
    });

    it('rejects a blank model id', () => {
        expect(() => createPipe(taskKey(AI_TASK.CHAT)).transform({ value: { provider: 'groq', model: '   ' } })).toThrow(HttpException);
    });

    it('rejects a value that is not an object with provider and model', () => {
        expect(() => createPipe(taskKey(AI_TASK.CHAT)).transform({ value: 'groq' })).toThrow(HttpException);
    });
});
