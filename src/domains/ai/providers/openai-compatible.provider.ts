import { LoggerService } from '@/shared/services/logger.service';
import { externalBreakerOptions, requestSignal } from '@/shared/utils/circuit-breaker.util';
import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import CircuitBreaker from 'opossum';
import { AI_CALL_LIMITS } from '../constants/ai-call.constant';
import { AiCallOptions, ChatHistoryMessage, ChatParams, ChatResponse } from './ai-provider.interface';

type OpenAiChatApiResponse = {
    choices: Array<{ message: { content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }>;
    usage?: { total_tokens?: number };
};

export abstract class OpenAiCompatibleProvider {
    /** Guards every HTTP call of this provider (chat and generateContent). One breaker per provider instance; instances are cached per provider type. */
    private readonly apiBreaker = new CircuitBreaker(async (call: () => Promise<unknown>) => call(), externalBreakerOptions(AI_CALL_LIMITS.BREAKER_TIMEOUT_MS));

    protected abstract readonly apiKey: string;
    protected abstract readonly chatUrl: string;
    protected abstract readonly logger: LoggerService;

    public async chat(params: ChatParams): Promise<ChatResponse> {
        const modelName = params.model ?? (await this.getChatModelName());
        const resolvedModel = this.resolveModelName(modelName);
        const messages = this.buildOpenAiMessages(params.systemPrompt, params.history);
        const body = this.buildChatBody(resolvedModel, messages, params);
        try {
            const response = await this.postGuarded<OpenAiChatApiResponse>(this.chatUrl, body, params, {
                headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
            });
            const choice = response.data.choices[0];
            const msg = choice?.message;
            const finishReason = (choice as { finish_reason?: string })?.finish_reason;
            if (msg?.tool_calls?.length) {
                const tc = msg.tool_calls[0];
                return { type: 'tool_call', name: tc.function.name, params: JSON.parse(tc.function.arguments) as unknown, toolCallId: tc.id };
            }
            if (finishReason === 'tool_calls' && !msg?.tool_calls?.length) {
                this.logger.warn(`chat.stripped_tool_calls model=${resolvedModel} finish_reason=tool_calls but tool_calls missing — provider may have stripped them`);
            }
            return { type: 'text', content: msg?.content ?? '', tokenCount: response.data.usage?.total_tokens };
        } catch (error) {
            this.handleApiError(error, 'chat', resolvedModel);
            throw error;
        }
    }

    /**
     * POST through this provider's breaker. The request stops at the caller's signal or at `call.timeoutMs`, whichever comes
     * first, so an abandoned call does not keep running on the provider.
     */
    protected async postGuarded<T = unknown>(url: string, body: unknown, call: AiCallOptions, config: AxiosRequestConfig = {}): Promise<AxiosResponse<T>> {
        const timeoutMs = call.timeoutMs ?? AI_CALL_LIMITS.DEFAULT_REQUEST_TIMEOUT_MS;
        const guarded: AxiosRequestConfig = { ...config, signal: requestSignal(timeoutMs, call.signal) };
        return (await this.apiBreaker.fire(async () => axios.post<T>(url, body, guarded))) as AxiosResponse<T>;
    }

    protected resolveModelName(modelName: string): string {
        return modelName;
    }

    protected buildChatBody(resolvedModel: string, messages: unknown[], params: ChatParams): Record<string, unknown> {
        const body: Record<string, unknown> = { model: resolvedModel, messages };
        if (params.tools.length > 0) {
            body.tools = params.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
            body.tool_choice = 'auto';
        }
        return body;
    }

    protected buildOpenAiMessages(systemPrompt: string, history: ChatHistoryMessage[]): unknown[] {
        const messages: unknown[] = [{ role: 'system', content: systemPrompt }];
        for (const msg of history) {
            if (msg.role === 'user') {
                messages.push({ role: 'user', content: msg.content });
            } else if (msg.role === 'assistant') {
                if (msg.toolCalls?.length) {
                    messages.push({
                        role: 'assistant',
                        content: null,
                        tool_calls: msg.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })),
                    });
                } else {
                    messages.push({ role: 'assistant', content: msg.content });
                }
            } else if (msg.role === 'tool') {
                messages.push({ role: 'tool', tool_call_id: msg.toolCallId ?? '', content: msg.content });
            }
        }
        return messages;
    }

    public abstract getChatModelName(userId?: string): Promise<string>;
    protected abstract getModelName(userId?: string): Promise<string>;
    protected abstract handleApiError(error: unknown, operation: string, modelName: string): void;
}
