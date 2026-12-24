import type { EmbeddingModelSpec } from '../constants/embedding-spec.constant';

/**
 * Limits for one AI call. `signal` aborts the HTTP request when the caller gives up. `timeoutMs` caps the request itself;
 * chat uses the provider default when it is unset.
 */
export interface AiCallOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
}

export interface GenerateContentOptions extends AiCallOptions {
    audioBuffer?: Buffer;
    audioMimeType?: string;
    /** Ask the provider for a JSON-only reply (native JSON mode where supported). Parsing still runs as a safety net. */
    json?: boolean;
    /** Model id for this call. Unset: the provider's configured text model. */
    model?: string;
}

export interface TranscribeOptions extends AiCallOptions {
    /** Model id for this call. Unset: the provider's configured audio model. */
    model?: string;
}

export interface ChatHistoryMessage {
    role: 'user' | 'assistant' | 'tool';
    content: string;
    toolCallId?: string;
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    toolName?: string;
}

export interface McpToolDeclaration {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export interface ChatParams extends AiCallOptions {
    systemPrompt: string;
    history: ChatHistoryMessage[];
    tools: McpToolDeclaration[];
    /** Model id for this call. Unset: the provider's configured chat model. */
    model?: string;
}

export type ChatResponse = { type: 'text'; content: string; tokenCount?: number } | { type: 'tool_call'; name: string; params: unknown; toolCallId: string };

export interface IAiProvider {
    generateContent(prompt: string, userId?: string, options?: GenerateContentOptions): Promise<string>;

    transcribeAudio(audioBuffer: Buffer, mimeType: string, sourceLanguage: string, userId?: string, options?: TranscribeOptions): Promise<string>;

    getModelName(userId?: string): Promise<string>;

    getAudioModelName(userId?: string): Promise<string>;

    getChatModelName(userId?: string): Promise<string>;

    chat(params: ChatParams): Promise<ChatResponse>;
}

/**
 * 'RETRIEVAL_DOCUMENT' when embedding content to be searched (a vocab),
 * 'RETRIEVAL_QUERY' when embedding the user's search string. Using the same
 * value for both silently degrades result quality — no error, no log.
 */
export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

/**
 * Deliberately NOT part of IAiProvider — that interface demands
 * generateContent/transcribeAudio/chat, none of which an embedding client
 * implements.
 */
export interface IEmbeddingProvider {
    embed(text: string, taskType: EmbeddingTaskType, spec: EmbeddingModelSpec): Promise<number[]>;
}
