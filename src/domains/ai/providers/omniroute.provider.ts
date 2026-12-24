import { ConfigService } from '@/domains/platform/config/services';
import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import { Injectable } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
// eslint-disable-next-line import/no-extraneous-dependencies
import FormData from 'form-data';
import { readChatModel } from '../utils/chat-model.util';
import { OPENAI_JSON_OBJECT_FORMAT } from '../utils/json-mode.util';
import { AiCallOptions, ChatParams, ChatResponse, GenerateContentOptions, IAiProvider, TranscribeOptions } from './ai-provider.interface';
import { OpenAiCompatibleProvider } from './openai-compatible.provider';

@Injectable()
export class OmniRouteProvider extends OpenAiCompatibleProvider implements IAiProvider {
    private static readonly DEFAULT_TEXT_MODEL = 'general-text-combo';
    private static readonly DEFAULT_AUDIO_MODEL = 'deepgram/nova-3';
    private static readonly AUDIO_MODEL_PROVIDER_MAP: Record<string, string> = {
        'gemini-2.5-flash-native-audio-latest': 'google',
        'gemini-2.5-flash-native-audio-preview-09-2025': 'google',
        'gemini-2.5-flash-native-audio-preview-12-2025': 'google',
        'gemini-3.1-flash-live-preview': 'google',
        'gemini-3.5-live-translate-preview': 'google',
        'whisper-large-v3': 'groq',
        'whisper-large-v3-turbo': 'groq',
        'distil-whisper-large-v3-en': 'groq',
        'nova-3': 'deepgram',
        'nova-2': 'deepgram',
        'whisper-large': 'deepgram',
        'whisper-1': 'openai',
        'gpt-4o-transcription': 'openai',
        'universal-3-pro': 'assemblyai',
        'universal-2': 'assemblyai',
        'qwen3-asr': 'qwen-code',
    };

    protected readonly apiKey: string;
    protected readonly chatUrl = 'https://omniroute.ngocquach.com/v1/chat/completions';
    private readonly transcriptionsUrl = 'https://omniroute.ngocquach.com/v1/audio/transcriptions';

    public constructor(
        private readonly configService: ConfigService,
        protected readonly logger: LoggerService,
    ) {
        super();
        const apiKey = process.env.OMNIROUTE_API_KEY;
        if (!apiKey) {
            throw new Error('OMNIROUTE_API_KEY environment variable is required');
        }
        this.apiKey = apiKey;
    }

    public override async chat(params: ChatParams): Promise<ChatResponse> {
        const response = await super.chat(params);
        if (response.type === 'text') {
            const stripped = this.stripOmniModelTag(response.content);
            if (!stripped && response.content) {
                this.logger.warn(`chat.omni.empty_after_strip contentLength=${response.content.length}`);
            }
            return { ...response, content: stripped };
        }
        return response;
    }

    public async generateContent(prompt: string, userId?: string, options?: GenerateContentOptions): Promise<string> {
        const modelName = options?.model ?? (await this.getModelName(userId));

        try {
            const response = await this.postGuarded(
                this.chatUrl,
                {
                    model: modelName,
                    messages: [
                        {
                            role: 'user',
                            content: prompt,
                        },
                    ],
                    ...(options?.json && OPENAI_JSON_OBJECT_FORMAT),
                },
                options ?? {},
                {
                    headers: {
                        Authorization: `Bearer ${this.apiKey}`,
                        'Content-Type': 'application/json',
                    },
                },
            );

            const content = (response.data as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0]?.message?.content;

            if (!content) {
                throw new Error('No content received from OmniRoute API');
            }

            return this.stripOmniModelTag(content);
        } catch (error) {
            this.handleApiError(error, 'generateContent', modelName);
            throw error;
        }
    }

    public async transcribeAudio(audioBuffer: Buffer, mimeType: string, sourceLanguage: string, userId?: string, options?: TranscribeOptions): Promise<string> {
        const modelName = options?.model ?? (await this.getAudioModelName(userId));

        try {
            const formData = new FormData();
            formData.append('file', audioBuffer, {
                filename: `audio.${this.getFileExtension(mimeType)}`,
                contentType: mimeType,
            });
            formData.append('model', modelName);
            formData.append('language', sourceLanguage);

            const headers = formData.getHeaders() as Record<string, string>;
            const response = await this.postGuarded<{ text?: string }>(this.transcriptionsUrl, formData, options ?? {}, {
                headers: {
                    Authorization: `Bearer ${this.apiKey}`,
                    ...headers,
                },
            });

            const text = response.data?.text?.trim();
            if (!text) {
                throw new Error('No transcript received from OmniRoute API');
            }

            return text;
        } catch (error) {
            if (this.shouldRetryWithDefaultAudioModel(error, modelName)) {
                this.logger.warn(`Configured OmniRoute audio model "${modelName}" is invalid for transcription. Falling back to "${OmniRouteProvider.DEFAULT_AUDIO_MODEL}".`);
                return this.transcribeWithModel(audioBuffer, mimeType, sourceLanguage, OmniRouteProvider.DEFAULT_AUDIO_MODEL, options ?? {});
            }

            this.handleApiError(error, 'transcribeAudio', modelName);
            throw error;
        }
    }

    public async getModelName(userId?: string): Promise<string> {
        const configValue = await this.configService.getConfig(userId || null, 'ai.model');
        return typeof configValue === 'string' && configValue.trim().length > 0 ? configValue : OmniRouteProvider.DEFAULT_TEXT_MODEL;
    }

    public async getChatModelName(userId?: string): Promise<string> {
        return readChatModel(this.configService, userId, async () => this.getModelName(userId));
    }

    public async getAudioModelName(userId?: string): Promise<string> {
        const audioModelConfig = await this.configService.getConfig(userId || null, 'ai.audio.model');
        if (typeof audioModelConfig === 'string' && audioModelConfig.trim().length > 0) {
            return this.normalizeAudioModelName(audioModelConfig);
        }

        return OmniRouteProvider.DEFAULT_AUDIO_MODEL;
    }

    protected handleApiError(error: unknown, operation: string, modelName: string): void {
        if (axios.isAxiosError(error)) {
            const axiosError = error as AxiosError<{ error?: { message?: string; type?: string } }>;

            if (axiosError.code === 'ERR_CANCELED') {
                return;
            }

            const statusCode = axiosError.response?.status;
            const errorData = axiosError.response?.data;

            let errorMessage: string;
            if (statusCode === 401) {
                errorMessage = 'OmniRoute API: Unauthorized. Please check your API key.';
            } else if (statusCode === 404) {
                errorMessage = `OmniRoute API: Model "${modelName}" not found or endpoint not available.`;
            } else if (statusCode === 429) {
                errorMessage = 'OmniRoute API: Rate limit exceeded. Please try again later.';
            } else if (statusCode === 400) {
                errorMessage = 'OmniRoute API: Bad request.';
            } else if (statusCode) {
                errorMessage = `OmniRoute API: Request failed with status ${statusCode}.`;
            } else {
                errorMessage = `OmniRoute API ${operation} failed: ${axiosError.code ?? 'network error'}`;
            }

            this.logger.error(`${errorMessage} statusCode=${statusCode ?? 'none'} type=${errorData?.error?.type ?? 'none'} model=${modelName} operation=${operation}`);
            return;
        }

        this.logger.error(`OmniRoute API ${operation} error: ${describeError(error)}`);
    }

    private stripOmniModelTag(content: string): string {
        return content.replace(/<omniModel>[^<]*<\/omniModel>/g, '').trimEnd();
    }

    private getFileExtension(mimeType: string): string {
        const mimeToExt: Record<string, string> = {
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
            'audio/webm': 'webm',
        };

        const ext = mimeToExt[mimeType.toLowerCase()];
        if (ext) {
            return ext;
        }

        this.logger.warn(`Unknown audio MIME type: ${mimeType}, defaulting to wav`);
        return 'wav';
    }

    private async transcribeWithModel(audioBuffer: Buffer, mimeType: string, sourceLanguage: string, modelName: string, call: AiCallOptions): Promise<string> {
        const formData = new FormData();
        formData.append('file', audioBuffer, {
            filename: `audio.${this.getFileExtension(mimeType)}`,
            contentType: mimeType,
        });
        formData.append('model', modelName);
        formData.append('language', sourceLanguage);

        const headers = formData.getHeaders() as Record<string, string>;
        const response = await this.postGuarded<{ text?: string }>(this.transcriptionsUrl, formData, call, {
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                ...headers,
            },
        });

        const text = response.data?.text?.trim();
        if (!text) {
            throw new Error('No transcript received from OmniRoute API');
        }

        return text;
    }

    private normalizeAudioModelName(modelName: string): string {
        const trimmedModelName = modelName.trim();

        if (trimmedModelName.includes('/')) {
            return trimmedModelName;
        }

        if (trimmedModelName === 'general-audio-combo') {
            return OmniRouteProvider.DEFAULT_AUDIO_MODEL;
        }

        const providerName = OmniRouteProvider.AUDIO_MODEL_PROVIDER_MAP[trimmedModelName];
        if (providerName) {
            return `${providerName}/${trimmedModelName}`;
        }

        return `deepgram/${trimmedModelName}`;
    }

    private shouldRetryWithDefaultAudioModel(error: unknown, attemptedModel: string): boolean {
        if (attemptedModel === OmniRouteProvider.DEFAULT_AUDIO_MODEL || !axios.isAxiosError(error)) {
            return false;
        }

        const axiosError = error as AxiosError<{ error?: { message?: string } }>;
        const statusCode = axiosError.response?.status;
        const apiMessage = axiosError.response?.data?.error?.message;

        return statusCode === 400 && typeof apiMessage === 'string' && apiMessage.toLowerCase().includes('invalid transcription model');
    }
}
