import { appMessage } from '@/shared/utils/app-messages.util';
import { ChatRole } from '@prisma/client';
import { z } from 'zod';
import { ChatProcessor } from './chat.processor';

type TestLocale = 'en' | 'vi';

type TestReply = { type: 'text'; content: string; tokenCount?: number } | { type: 'tool_call'; name: string; params: unknown; toolCallId: string };

function toolStub(overrides: { name: string; description: string; isWrite: boolean; execute?: jest.Mock }) {
    return { schema: z.object({}), timeoutMs: 1000, execute: jest.fn().mockResolvedValue({ id: 'cmu59y103000413rio3j275ri' }), ...overrides };
}

// Stands in for AiTaskRunner: runs the chat call on the given provider, with no task override.
const runnerFor = (provider: object) => ({
    run: async (_task: unknown, _userId: unknown, _call: unknown, invoke: (target: unknown) => Promise<unknown>) => {
        const result = await invoke({ provider, options: {}, model: 'test-model' });
        return result;
    },
});

function buildProcessor(replyText: string, options: { steps?: TestReply[]; tool?: unknown } = {}) {
    const replies: TestReply[] = options.steps ?? [{ type: 'text', content: replyText, tokenCount: 3 }];
    const provider = { chat: jest.fn() };
    replies.forEach((reply) => provider.chat.mockResolvedValueOnce(reply));
    provider.chat.mockResolvedValue(replies[replies.length - 1]);
    const aiTaskRunner = runnerFor(provider);
    const userRepository = { findById: jest.fn().mockResolvedValue({ firstName: 'An', lastName: 'Nguyen', role: 'MEMBER' }) };
    const chatMessageRepository = {
        findLastN: jest.fn().mockResolvedValue([{ id: 'msg-1', role: ChatRole.USER, message: 'hello' }]),
        create: jest.fn().mockResolvedValue({ id: 'saved-1' }),
    };
    const redisPubSub = { publish: jest.fn().mockResolvedValue(undefined) };
    const redisService = {
        get: jest.fn().mockResolvedValue(null),
        del: jest.fn().mockResolvedValue(undefined),
        createBlockingClient: jest.fn().mockReturnValue({ brpop: jest.fn().mockResolvedValue(['key', 'confirmed']), disconnect: jest.fn() }),
    };
    const mcpToolRegistry = { getToolsForTier: jest.fn().mockReturnValue(options.tool ? [options.tool] : []), getToolByName: jest.fn().mockReturnValue(options.tool) };
    const abortRegistry = { create: jest.fn().mockReturnValue(new AbortController().signal), delete: jest.fn() };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

    const processor = new ChatProcessor(
        redisPubSub as never,
        redisService as never,
        aiTaskRunner as never,
        userRepository as never,
        chatMessageRepository as never,
        mcpToolRegistry as never,
        abortRegistry as never,
        logger as never,
    );

    return { processor, provider, chatMessageRepository, redisPubSub };
}

function chatJob(locale?: TestLocale) {
    return { id: 'job-1', data: { userId: 'user-1', messageId: 'msg-1', tier: 'MEMBER', ...(locale ? { locale } : {}) } };
}

describe('ChatProcessor reply handling', () => {
    it('replaces a bare OUT_OF_SCOPE reply with the fixed message in the user language', async () => {
        // Arrange
        const { processor, provider, chatMessageRepository, redisPubSub } = buildProcessor('OUT_OF_SCOPE');

        // Act
        await processor.handleChatJob(chatJob('vi') as never);

        // Assert
        expect(provider.chat).toHaveBeenCalledTimes(1);
        expect(chatMessageRepository.create).toHaveBeenCalledWith('user-1', ChatRole.ASSISTANT, appMessage('outOfScope', 'vi'));
        expect(redisPubSub.publish).toHaveBeenLastCalledWith(expect.any(String), { message: appMessage('outOfScope', 'vi') });
    });

    it('treats the marker with wrapping punctuation as out of scope', async () => {
        // Arrange
        const { processor, chatMessageRepository } = buildProcessor('"OUT_OF_SCOPE."');

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        expect(chatMessageRepository.create).toHaveBeenCalledWith('user-1', ChatRole.ASSISTANT, appMessage('outOfScope', 'en'));
    });

    it('saves a reply that only mentions the marker inside a sentence as normal text', async () => {
        // Arrange
        const content = 'OUT_OF_SCOPE is not something I can answer here.';
        const { processor, provider, chatMessageRepository } = buildProcessor(content);

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        expect(provider.chat).toHaveBeenCalledTimes(1);
        expect(chatMessageRepository.create).toHaveBeenCalledWith('user-1', ChatRole.ASSISTANT, content, [], 3, expect.any(Number));
    });

    it('tells the model to use search_vocab_semantic for meaning-based lookups', async () => {
        // Arrange
        const { processor, provider } = buildProcessor('You have 3 folders.');

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        expect(provider.chat).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: expect.stringContaining('search_vocab_semantic') }));
    });

    it('makes one AI call and saves the answer for an in-scope question', async () => {
        // Arrange
        const { processor, provider, chatMessageRepository } = buildProcessor('You have 3 folders.');

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        expect(provider.chat).toHaveBeenCalledTimes(1);
        expect(chatMessageRepository.create).toHaveBeenCalledWith('user-1', ChatRole.ASSISTANT, 'You have 3 folders.', [], 3, expect.any(Number));
    });
});

describe('ChatProcessor tool events and reply privacy', () => {
    it('shows a generic status label instead of the tool description', async () => {
        // Arrange
        const tool = toolStub({ name: 'get_vocab_detail', description: 'Get full details of a vocab item by ID', isWrite: false });
        const { processor, redisPubSub } = buildProcessor('', {
            tool,
            steps: [
                { type: 'tool_call', name: 'get_vocab_detail', params: { vocabId: 'v-1' }, toolCallId: 'tc-1' },
                { type: 'text', content: 'Here is the word.', tokenCount: 3 },
            ],
        });

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        const toolEvent = redisPubSub.publish.mock.calls.find(([, payload]) => (payload as { type?: string }).type === 'tool_used');
        expect(toolEvent).toBeDefined();
        const label = (toolEvent?.[1] as { label: string }).label;
        expect(label).not.toContain('by ID');
        expect(label).not.toContain('get_vocab_detail');
    });

    it('tells the model never to reveal internal ids, tool names or raw data', async () => {
        // Arrange
        const { processor, provider } = buildProcessor('You have 3 folders.');

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        expect(provider.chat).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: expect.stringContaining('Never show internal IDs') }));
    });

    it('removes internal ids from the answer before it is saved and shown', async () => {
        // Arrange
        const { processor, chatMessageRepository, redisPubSub } = buildProcessor('Your folder is "Travel" (ID: cmu59y103000413rio3j275ri). It has 3 words.');

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        const clean = 'Your folder is "Travel". It has 3 words.';
        expect(chatMessageRepository.create).toHaveBeenCalledWith('user-1', ChatRole.ASSISTANT, clean, [], 3, expect.any(Number));
        expect(redisPubSub.publish).toHaveBeenLastCalledWith(expect.any(String), { message: clean });
    });

    it('never saves raw tool data as the answer when a write succeeds without a summary', async () => {
        // Arrange
        const tool = toolStub({
            name: 'create_vocab',
            description: 'Create a vocab entry.',
            isWrite: true,
            execute: jest.fn().mockResolvedValue({ id: 'cmu59y103000413rio3j275ri', textSource: 'apple' }),
        });
        const { processor, chatMessageRepository } = buildProcessor('', {
            tool,
            steps: [
                { type: 'tool_call', name: 'create_vocab', params: { textSource: 'apple' }, toolCallId: 'tc-1' },
                { type: 'text', content: '', tokenCount: 0 },
            ],
        });

        // Act
        await processor.handleChatJob(chatJob() as never);

        // Assert
        const savedAnswer = chatMessageRepository.create.mock.calls[0][2] as string;
        expect(savedAnswer).not.toContain('cmu59y');
        expect(savedAnswer).not.toContain('{');
    });
});
