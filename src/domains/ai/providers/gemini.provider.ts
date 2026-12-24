import { ConfigService } from '@/domains/platform/config/services';
import { LoggerService } from '@/shared/services/logger.service';
import { externalBreakerOptions } from '@/shared/utils/circuit-breaker.util';
import { describeError } from '@/shared/utils/error-description.util';
import { Content, GenerativeModel, GoogleGenerativeAI, Part, SingleRequestOptions } from '@google/generative-ai';
import { Injectable } from '@nestjs/common';
import CircuitBreaker from 'opossum';
import { AI_CALL_LIMITS } from '../constants/ai-call.constant';
import { readChatModel } from '../utils/chat-model.util';
import { AI_CONFIG } from '../utils/const.util';
import { GEMINI_JSON_GENERATION_CONFIG } from '../utils/json-mode.util';
import { buildTranscriptionPrompt } from '../utils/transcription-prompt.util';
import { AiCallOptions, ChatHistoryMessage, ChatParams, ChatResponse, GenerateContentOptions, IAiProvider, TranscribeOptions } from './ai-provider.interface';

@Injectable()
export class GeminiProvider implements IAiProvider {
    private readonly genAI: GoogleGenerativeAI;
    /** Guards every model call: when Gemini is down, calls fail fast instead of hanging on the HTTP timeout. */
    private readonly breaker: CircuitBreaker<[() => Promise<unknown>], unknown>;

    public constructor(
        private readonly configService: ConfigService,
        private readonly logger: LoggerService,
    ) {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            throw new Error('GEMINI_API_KEY environment variable is required');
        }
        this.genAI = new GoogleGenerativeAI(apiKey);
        this.breaker = new CircuitBreaker<[() => Promise<unknown>], unknown>(async (call) => call(), externalBreakerOptions(AI_CALL_LIMITS.BREAKER_TIMEOUT_MS));
    }

    /**
     * Core function to handle interaction with the AI Model.
     * Supports both text-only and multimodal (audio + text) requests.
     */
    public async generateContent(prompt: string, userId?: string, options?: GenerateContentOptions): Promise<string> {
        try {
            const hasAudio = !!(options?.audioBuffer && options?.audioMimeType);
            // JSON mode only for text requests; audio transcription keeps its plain reply
            const modelName = options?.model ?? (hasAudio ? await this.getAudioModelName(userId) : await this.getModelName(userId));
            const model = this.buildModel(modelName, options?.json === true && !hasAudio);
            const requestParts: (string | { inlineData: { data: string; mimeType: string } })[] = [prompt];

            // Validate and attach audio if present
            if (hasAudio && options.audioBuffer && options.audioMimeType) {
                const audioPart = {
                    inlineData: {
                        data: options.audioBuffer.toString('base64'),
                        mimeType: options.audioMimeType,
                    },
                };
                requestParts.push(audioPart);
            }

            // Execute request (SDK usually handles single string or array of parts)
            // The SDK aborts the request at its timeout or when the caller's signal fires, so a cancelled call stops.
            const result = await this.callGuarded(async () => model.generateContent(requestParts, this.requestOptions(options)));

            if (!result.response) {
                throw new Error('No response received from model');
            }

            return result.response.text();
        } catch (error) {
            // Centralized error handling/logging could go here
            this.logger.error(`Error generating content: ${describeError(error)}`);
            throw error;
        }
    }

    /**
     * Wrapper function specifically for Audio Transcription.
     * Reuses generateContent to avoid logic duplication.
     */
    public async transcribeAudio(audioBuffer: Buffer, mimeType: string, sourceLanguage: string, userId?: string, options?: TranscribeOptions): Promise<string> {
        // Construct a specific prompt for transcription
        const prompt = buildTranscriptionPrompt(sourceLanguage);

        // Reuse the core function
        const text = await this.generateContent(prompt, userId, {
            audioBuffer,
            audioMimeType: mimeType,
            model: options?.model,
            signal: options?.signal,
            timeoutMs: options?.timeoutMs,
        });

        return text.trim();
    }

    public async getModelName(userId?: string): Promise<string> {
        const configValue = await this.configService.getConfig(userId || null, 'ai.model');
        return configValue && typeof configValue === 'string' ? configValue : AI_CONFIG.models?.[0] || '';
    }

    public async getAudioModelName(userId?: string): Promise<string> {
        const audioModelConfig = await this.configService.getConfig(userId || null, 'ai.audio.model');
        if (audioModelConfig && typeof audioModelConfig === 'string') {
            return audioModelConfig;
        }
        return this.getModelName(userId);
    }

    public async getChatModelName(userId?: string): Promise<string> {
        return readChatModel(this.configService, userId, async () => this.getModelName(userId));
    }

    public async chat(params: ChatParams): Promise<ChatResponse> {
        const modelName = params.model ?? ((await this.getChatModelName()) || 'gemini-1.5-flash');
        const functionDeclarations = params.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters as unknown as import('@google/generative-ai').FunctionDeclarationSchema,
        }));

        const model = this.genAI.getGenerativeModel({
            model: modelName,
            systemInstruction: params.systemPrompt,
            ...(functionDeclarations.length > 0 && { tools: [{ functionDeclarations }] }),
        });

        const contents = this.buildGeminiContents(params.history);
        const result = await this.callGuarded(async () => model.generateContent({ contents }, this.requestOptions(params)));
        const response = result.response;

        const parts = response.candidates?.[0]?.content?.parts ?? [];
        const funcCallPart = parts.find((p: Part) => p.functionCall);
        if (funcCallPart?.functionCall) {
            const fc = funcCallPart.functionCall;
            return {
                type: 'tool_call',
                name: fc.name,
                params: fc.args as unknown,
                toolCallId: `gemini-${fc.name}-${Date.now()}`,
            };
        }

        return {
            type: 'text',
            content: response.text(),
            tokenCount: response.usageMetadata?.totalTokenCount,
        };
    }

    private buildGeminiContents(history: ChatHistoryMessage[]): Content[] {
        const contents: Content[] = [];

        for (const msg of history) {
            if (msg.role === 'user') {
                contents.push({ role: 'user', parts: [{ text: msg.content }] });
            } else if (msg.role === 'assistant') {
                if (msg.toolCalls?.length) {
                    const tc = msg.toolCalls[0];
                    contents.push({
                        role: 'model',
                        parts: [{ functionCall: { name: tc.name, args: JSON.parse(tc.arguments) as Record<string, unknown> } }],
                    });
                } else {
                    contents.push({ role: 'model', parts: [{ text: msg.content }] });
                }
            } else if (msg.role === 'tool') {
                contents.push({
                    role: 'user',
                    parts: [{ functionResponse: { name: msg.toolName ?? 'unknown', response: { result: msg.content } } }],
                });
            }
        }

        return contents;
    }

    private async callGuarded<T>(call: () => Promise<T>): Promise<T> {
        return this.breaker.fire(call) as Promise<T>;
    }

    /** SDK options for one call: its timeout, plus the caller's signal so a cancelled call stops. */
    private requestOptions(call: AiCallOptions = {}): SingleRequestOptions {
        return { timeout: call.timeoutMs ?? AI_CALL_LIMITS.DEFAULT_REQUEST_TIMEOUT_MS, signal: call.signal };
    }

    private buildModel(modelName: string, jsonMode: boolean): GenerativeModel {
        return this.genAI.getGenerativeModel({
            model: modelName,
            ...(jsonMode && { generationConfig: GEMINI_JSON_GENERATION_CONFIG }),
        });
    }
}
