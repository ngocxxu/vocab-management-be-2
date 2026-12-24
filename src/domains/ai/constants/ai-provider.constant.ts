/** Every provider an AI call can be routed to. The provider factory and the config validation both read this list. */
export const AI_PROVIDER_VALUES = ['gemini', 'openrouter', 'groq', 'omniroute', 'cloudflare'] as const;

export type AiProviderType = (typeof AI_PROVIDER_VALUES)[number];

export const isAiProviderType = (value: string): value is AiProviderType => (AI_PROVIDER_VALUES as readonly string[]).includes(value);
