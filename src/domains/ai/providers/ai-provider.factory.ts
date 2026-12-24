import { ConfigService } from '@/domains/platform/config/services';
import { LoggerService } from '@/shared/services/logger.service';
import { Injectable } from '@nestjs/common';
import { AiProviderType, isAiProviderType } from '../constants/ai-provider.constant';
import { AiTaskKind } from '../constants/ai-task.constant';
import { IAiProvider } from './ai-provider.interface';
import { CloudflareProvider } from './cloudflare.provider';
import { GeminiProvider } from './gemini.provider';
import { GroqProvider } from './groq.provider';
import { OmniRouteProvider } from './omniroute.provider';
import { OpenRouterProvider } from './openrouter.provider';

/** `legacy`: the kind's own key (ai.chat.provider or ai.audio.provider) chose it. `default`: ai.provider chose it, or the fallback did. */
export type AiProviderSource = 'legacy' | 'default';

/** The key a kind reads before ai.provider. Text calls have none. */
const LEGACY_PROVIDER_KEY: Partial<Record<AiTaskKind, string>> = {
    chat: 'ai.chat.provider',
    audio: 'ai.audio.provider',
};

@Injectable()
export class AiProviderFactory {
    /** Keyed by provider type only. `createProvider` ignores the user and chat model names are read without a user, so one instance per type is enough. */
    private readonly providerCache = new Map<AiProviderType, IAiProvider>();

    public constructor(
        private readonly configService: ConfigService,
        private readonly logger: LoggerService,
    ) {}

    public async getProvider(userId?: string): Promise<IAiProvider> {
        return this.getProviderByType((await this.resolveProviderType('text', userId)).providerType);
    }

    public async getAudioProvider(userId?: string): Promise<IAiProvider> {
        return this.getProviderByType((await this.resolveProviderType('audio', userId)).providerType);
    }

    public async getChatProvider(userId?: string): Promise<IAiProvider> {
        return this.getProviderByType((await this.resolveProviderType('chat', userId)).providerType);
    }

    /** The provider a kind of call uses, and which setting chose it. */
    public async resolveProviderType(kind: AiTaskKind, userId?: string): Promise<{ providerType: AiProviderType; source: AiProviderSource }> {
        const legacyKey = LEGACY_PROVIDER_KEY[kind];
        const legacyType = legacyKey ? await this.readProviderType(legacyKey, userId) : undefined;
        if (legacyType) {
            return { providerType: legacyType, source: 'legacy' };
        }

        const defaultType = await this.readProviderType('ai.provider', userId);
        return { providerType: defaultType ?? 'gemini', source: 'default' };
    }

    /** The cached provider for a type. A type whose API key is not set throws here. */
    public getProviderByType(providerType: AiProviderType): IAiProvider {
        const cached = this.providerCache.get(providerType);
        if (cached) {
            return cached;
        }

        const provider = this.createProvider(providerType);
        this.providerCache.set(providerType, provider);

        return provider;
    }

    /** The stored value when it names a known provider. Anything else is logged and ignored. */
    private async readProviderType(key: string, userId?: string): Promise<AiProviderType | undefined> {
        const configValue = await this.configService.getConfig(userId || null, key);
        if (!configValue || typeof configValue !== 'string') {
            return undefined;
        }

        const provider = configValue.toLowerCase();
        if (isAiProviderType(provider)) {
            return provider;
        }

        this.logger.warn(`Invalid ${key} value: ${configValue}, ignoring it`);
        return undefined;
    }

    private createProvider(providerType: AiProviderType): IAiProvider {
        switch (providerType) {
            case 'gemini':
                this.validateApiKey('GEMINI_API_KEY');
                return new GeminiProvider(this.configService, this.logger);

            case 'openrouter':
                this.validateApiKey('OPENROUTER_API_KEY');
                return new OpenRouterProvider(this.configService, this.logger);

            case 'groq':
                this.validateApiKey('GROQ_API_KEY');
                return new GroqProvider(this.configService, this.logger);

            case 'omniroute':
                this.validateApiKey('OMNIROUTE_API_KEY');
                return new OmniRouteProvider(this.configService, this.logger);

            case 'cloudflare':
                this.validateApiKey('CLOUDFLARE_AI_API_KEY');
                this.validateApiKey('CLOUDFLARE_ACCOUNT_ID');
                return new CloudflareProvider(this.configService, this.logger);

            default:
                this.logger.warn(`Unknown provider type: ${String(providerType)}, defaulting to gemini`);
                this.validateApiKey('GEMINI_API_KEY');
                return new GeminiProvider(this.configService, this.logger);
        }
    }

    private validateApiKey(keyName: string): void {
        const apiKey = process.env[keyName];
        if (!apiKey) {
            throw new Error(`${keyName} environment variable is required`);
        }
    }
}
