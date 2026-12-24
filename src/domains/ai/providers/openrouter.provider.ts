import { ConfigService } from '@/domains/platform/config/services';
import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import { Injectable } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { readChatModel } from '../utils/chat-model.util';
import { AI_CONFIG } from '../utils/const.util';
import { OPENAI_JSON_OBJECT_FORMAT } from '../utils/json-mode.util';
import { buildTranscriptionPrompt } from '../utils/transcription-prompt.util';
import { GenerateContentOptions, IAiProvider, TranscribeOptions } from './ai-provider.interface';
import { OpenAiCompatibleProvider } from './openai-compatible.provider';

@Injectable()
export class OpenRouterProvider extends OpenAiCompatibleProvider implements IAiProvider {
    protected readonly apiKey: string;
    protected readonly chatUrl = 'https://openrouter.ai/api/v1/chat/completions';

    public constructor(
        private readonly configService: ConfigService,
        protected readonly logger: LoggerService,
    ) {
        super();
        const apiKey = process.env.OPENROUTER_API_KEY;
        if (!apiKey) {
            throw new Error('OPENROUTER_API_KEY environment variable is required');
        }
        this.apiKey = apiKey;
    }

    public async generateContent(prompt: string, userId?: string, options?: GenerateContentOptions): Promise<string> {
        // 1. Prepare Model & Logic common
        const hasAudio = !!(options?.audioBuffer && options?.audioMimeType);
        const modelName = options?.model ?? (hasAudio ? await this.getAudioModelName(userId) : await this.getModelName(userId));
        const openRouterModelName = this.mapModelNameToOpenRouter(modelName);

        // 2. Build Content Payload
        const content: Array<{
            type: 'text' | 'input_audio';
            text?: string;
            input_audio?: { data: string; format: string };
        }> = [
            {
                type: 'text',
                text: prompt,
            },
        ];

        // 3. Process Audio (Centralized Logic)
        // Only write logic to convert base64 and map format HERE
        if (options?.audioBuffer && options?.audioMimeType) {
            const audioFormat = this.mapMimeTypeToFormat(options.audioMimeType);
            content.push({
                type: 'input_audio',
                input_audio: {
                    data: options.audioBuffer.toString('base64'),
                    format: audioFormat,
                },
            });
        }

        try {
            // 4. Call API
            const response = await this.postGuarded(
                this.chatUrl,
                {
                    model: openRouterModelName,
                    messages: [
                        {
                            role: 'user',
                            content,
                        },
                    ],
                    // JSON mode only for text requests; audio requests keep their plain transcript reply
                    ...(options?.json && !hasAudio && OPENAI_JSON_OBJECT_FORMAT),
                },
                options ?? {},
                {
                    headers: {
                        Authorization: `Bearer ${this.apiKey}`,
                        'Content-Type': 'application/json',
                    },
                },
            );

            return (response.data as { choices: { message: { content: string } }[] })?.choices?.[0]?.message?.content || '';
        } catch (error) {
            this.handleApiError(error, 'generateContent', openRouterModelName);
            throw error;
        }
    }

    public async transcribeAudio(audioBuffer: Buffer, mimeType: string, sourceLanguage: string, userId?: string, options?: TranscribeOptions): Promise<string> {
        const prompt = buildTranscriptionPrompt(sourceLanguage);

        const result = await this.generateContent(prompt, userId, {
            audioBuffer,
            audioMimeType: mimeType,
            model: options?.model,
            signal: options?.signal,
            timeoutMs: options?.timeoutMs,
        });

        return result.trim();
    }

    public async getModelName(userId?: string): Promise<string> {
        const configValue = await this.configService.getConfig(userId || null, 'ai.model');
        return configValue && typeof configValue === 'string' ? configValue : AI_CONFIG.models?.[0] || '';
    }

    public async getChatModelName(userId?: string): Promise<string> {
        return readChatModel(this.configService, userId, async () => this.getModelName(userId));
    }

    public async getAudioModelName(userId?: string): Promise<string> {
        const audioModelConfig = await this.configService.getConfig(userId || null, 'ai.audio.model');
        if (audioModelConfig && typeof audioModelConfig === 'string') {
            return audioModelConfig;
        }
        return this.getModelName(userId);
    }

    protected override resolveModelName(modelName: string): string {
        return this.mapModelNameToOpenRouter(modelName);
    }

    protected handleApiError(error: unknown, operation: string, modelName: string): void {
        if (axios.isAxiosError(error)) {
            const axiosError = error as AxiosError<{ error?: { message?: string; type?: string } }>;
            const statusCode = axiosError.response?.status;
            const errorData = axiosError.response?.data;

            let errorMessage = `OpenRouter API ${operation} failed`;
            if (statusCode === 401) {
                errorMessage = 'OpenRouter API: Unauthorized. Please check your API key.';
            } else if (statusCode === 402) {
                errorMessage = 'OpenRouter API: Payment required. Please check your account credits.';
            } else if (statusCode === 404) {
                errorMessage = `OpenRouter API: Model "${modelName}" not found or endpoint not available.`;
            } else if (statusCode === 429) {
                errorMessage = 'OpenRouter API: Rate limit exceeded. Please try again later.';
            } else if (statusCode === 400) {
                errorMessage = 'OpenRouter API: Bad request.';
            } else if (statusCode) {
                errorMessage = `OpenRouter API: Request failed with status ${statusCode}.`;
            }

            this.logger.error(`${errorMessage} statusCode=${statusCode ?? 'none'} type=${errorData?.error?.type ?? 'none'} model=${modelName} operation=${operation}`);
        } else {
            this.logger.error(`OpenRouter API ${operation} error: ${describeError(error)}`);
        }
    }

    private mapModelNameToOpenRouter(modelName: string): string {
        if (modelName.startsWith('google/') || modelName.includes('/')) {
            return modelName;
        }
        return `google/${modelName}`;
    }

    private mapMimeTypeToFormat(mimeType: string): string {
        const mimeToFormat: Record<string, string> = {
            'audio/wav': 'wav',
            'audio/x-wav': 'wav',
            'audio/wave': 'wav',
            'audio/mpeg': 'mp3',
            'audio/mp3': 'mp3',
            'audio/aiff': 'aiff',
            'audio/x-aiff': 'aiff',
            'audio/aac': 'aac',
            'audio/ogg': 'ogg',
            'audio/vorbis': 'ogg',
            'audio/flac': 'flac',
            'audio/x-flac': 'flac',
            'audio/mp4': 'm4a',
            'audio/x-m4a': 'm4a',
            'audio/webm': 'wav',
        };

        const format = mimeToFormat[mimeType.toLowerCase()];
        if (format) {
            return format;
        }

        const extension = mimeType.split('/')[1]?.split(';')[0];
        if (extension && ['wav', 'mp3', 'aiff', 'aac', 'ogg', 'flac', 'm4a'].includes(extension)) {
            return extension;
        }

        this.logger.warn(`Unknown audio MIME type: ${mimeType}, defaulting to wav`);
        return 'wav';
    }
}
