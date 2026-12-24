import { ConfigService } from '@/domains/platform/config/services';
import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import { Injectable } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { readChatModel } from '../utils/chat-model.util';
import { CLOUDFLARE_AI_MODEL_TIER } from '../utils/cloudflare-models.const';
import { CloudflareChatResult, readCloudflareReply } from '../utils/cloudflare-reply.util';
import { ChatHistoryMessage, ChatParams, ChatResponse, GenerateContentOptions, IAiProvider, TranscribeOptions } from './ai-provider.interface';
import { OpenAiCompatibleProvider } from './openai-compatible.provider';

type CloudflareApiResponse<T> = {
    result: T;
    success: boolean;
    errors: Array<{ message?: string; code?: number }>;
};

@Injectable()
export class CloudflareProvider extends OpenAiCompatibleProvider implements IAiProvider {
    protected readonly apiKey: string;
    protected readonly chatUrl = '';
    private readonly baseUrl: string;

    public constructor(
        private readonly configService: ConfigService,
        protected readonly logger: LoggerService,
    ) {
        super();
        const apiKey = process.env.CLOUDFLARE_AI_API_KEY;
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
        if (!apiKey) throw new Error('CLOUDFLARE_AI_API_KEY environment variable is required');
        if (!accountId) throw new Error('CLOUDFLARE_ACCOUNT_ID environment variable is required');
        this.apiKey = apiKey;
        this.baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`;
    }

    public override async chat(params: ChatParams): Promise<ChatResponse> {
        const modelName = params.model ?? (await this.getChatModelName());
        const url = `${this.baseUrl}/${modelName}`;
        const messages = this.buildOpenAiMessages(params.systemPrompt, params.history);
        const body = this.buildChatBody(modelName, messages, params);

        try {
            const response = await this.postGuarded<CloudflareApiResponse<CloudflareChatResult>>(url, body, params, {
                headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
            });

            const reply = readCloudflareReply(response.data.result);

            if (reply.toolCalls.length) {
                const tc = reply.toolCalls[0];
                return {
                    type: 'tool_call',
                    name: tc.name,
                    params: tc.arguments,
                    toolCallId: tc.id ?? `cf-${Date.now()}`,
                };
            }

            return { type: 'text', content: reply.text ?? '' };
        } catch (error) {
            this.handleApiError(error, 'chat', modelName);
            throw error;
        }
    }

    // options.json is intentionally not sent: Workers AI JSON mode is not verified for these models.
    // Replies are still parsed with parseJsonOrThrow as a safety net.
    public async generateContent(prompt: string, userId?: string, options?: GenerateContentOptions): Promise<string> {
        if (options?.audioBuffer && options?.audioMimeType) {
            return this.transcribeAudio(options.audioBuffer, options.audioMimeType, '', userId, { signal: options.signal, timeoutMs: options.timeoutMs });
        }

        const modelName = options?.model ?? (await this.getModelName(userId));
        const url = `${this.baseUrl}/${modelName}`;

        try {
            const response = await this.postGuarded<CloudflareApiResponse<CloudflareChatResult>>(url, { messages: [{ role: 'user', content: prompt }] }, options ?? {}, {
                headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
            });

            const reply = readCloudflareReply(response.data.result);

            if (!reply.text) {
                if (reply.toolCalls.length) {
                    this.logger.warn(`[CloudflareProvider] Model ${modelName} emitted tool_call without tools in request: ${reply.toolCalls[0].name}`);
                } else {
                    this.logger.warn(`[CloudflareProvider] No text response from model ${modelName}`);
                }
                return '';
            }

            return reply.text;
        } catch (error) {
            this.handleApiError(error, 'generateContent', modelName);
            throw error;
        }
    }

    public async transcribeAudio(audioBuffer: Buffer, mimeType: string, _sourceLanguage: string, userId?: string, options?: TranscribeOptions): Promise<string> {
        const modelName = options?.model ?? (await this.getAudioModelName(userId));
        const url = `${this.baseUrl}/${modelName}`;

        try {
            const response = await this.postGuarded<CloudflareApiResponse<{ text?: string }>>(url, audioBuffer, options ?? {}, {
                headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': mimeType },
            });

            const text = response.data.result?.text;

            if (!text) {
                throw new Error('No transcript received from Cloudflare AI');
            }

            return text.trim();
        } catch (error) {
            this.handleApiError(error, 'transcribeAudio', modelName);
            throw error;
        }
    }

    public async getModelName(userId?: string): Promise<string> {
        const configValue = await this.configService.getConfig(userId || null, 'ai.model');
        if (configValue && typeof configValue === 'string') return configValue;
        return CLOUDFLARE_AI_MODEL_TIER.TEXT_GENERATION[0];
    }

    public async getChatModelName(userId?: string): Promise<string> {
        return readChatModel(this.configService, userId, async () => this.getModelName(userId));
    }

    public async getAudioModelName(userId?: string): Promise<string> {
        const configValue = await this.configService.getConfig(userId || null, 'ai.audio.model');
        if (configValue && typeof configValue === 'string') return configValue;
        // Fixed default. The old random pick changed the model on every call, so no one could tell which model graded a result.
        return CLOUDFLARE_AI_MODEL_TIER.AUDIO_TRANSCRIPTION[0];
    }

    // Cloudflare Workers AI: content must be string (no null)
    protected override buildOpenAiMessages(systemPrompt: string, history: ChatHistoryMessage[]): unknown[] {
        return super.buildOpenAiMessages(systemPrompt, history).map((m) => {
            const msg = m as { role: string; content: string | null; tool_calls?: unknown[] };
            return msg.content === null ? { ...msg, content: '' } : msg;
        });
    }

    protected override buildChatBody(_resolvedModel: string, messages: unknown[], params: ChatParams): Record<string, unknown> {
        const body: Record<string, unknown> = { messages };
        if (params.tools.length > 0) {
            body.tools = params.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
            body.tool_choice = 'auto';
        }
        return body;
    }

    protected handleApiError(error: unknown, operation: string, modelName: string): void {
        if (axios.isAxiosError(error)) {
            const axiosError = error as AxiosError<{ errors?: Array<{ message?: string; code?: number }> }>;
            const statusCode = axiosError.response?.status;
            const errors = axiosError.response?.data?.errors;
            const errCode = errors?.[0]?.code ?? 'none';

            let errorMessage = `Cloudflare AI ${operation} failed`;
            if (statusCode === 401) {
                errorMessage = 'Cloudflare AI: Unauthorized. Please check your API key.';
            } else if (statusCode === 429) {
                errorMessage = 'Cloudflare AI: Rate limit exceeded. Please try again later.';
            } else if (statusCode === 400) {
                errorMessage = 'Cloudflare AI: Bad request.';
            } else if (statusCode) {
                errorMessage = `Cloudflare AI: Request failed with status ${statusCode}.`;
            }

            this.logger.error(`${errorMessage} statusCode=${statusCode ?? 'none'} code=${errCode} model=${modelName} operation=${operation}`);
        } else {
            this.logger.error(`Cloudflare AI ${operation} error: ${describeError(error)}`);
        }
    }
}
