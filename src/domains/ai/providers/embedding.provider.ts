import { EMBEDDING_CALL_TASK, EmbeddingCallTask, type EmbeddingModelSpec } from '@/domains/ai/constants';
import { LoggerService } from '@/shared';
import { EmbedContentRequest, GoogleGenerativeAI, SingleRequestOptions, TaskType } from '@google/generative-ai';
import { Injectable } from '@nestjs/common';
import type { AiCallStatus } from '@prisma/client';
import CircuitBreaker from 'opossum';
import { AiCallGateService } from '../services/ai-call-gate.service';
import { AiCallLogService } from '../services/ai-call-log.service';
import { classifyAiCallError } from '../utils/ai-call-status.util';
import { withAiCallTimeout } from '../utils/ai-job.util';
import { EmbeddingTaskType, IEmbeddingProvider } from './ai-provider.interface';

/** The deadline of one embedding call. At the deadline the Gemini request is aborted, not only given up on. */
export const EMBED_TIMEOUT_MS = 15_000;

/**
 * Deliberately tolerant: embedding calls are slow by nature and a handful of
 * transient failures should not trip the circuit. `timeout` bounds a hung call
 * so it cannot pin a request thread waiting on the network.
 */
const BREAKER_OPTIONS = {
    timeout: EMBED_TIMEOUT_MS,
    errorThresholdPercentage: 50,
    resetTimeout: 30_000,
    volumeThreshold: 5,
};

const TASK_TYPE_MAP: Record<EmbeddingTaskType, TaskType> = {
    RETRIEVAL_DOCUMENT: TaskType.RETRIEVAL_DOCUMENT,
    RETRIEVAL_QUERY: TaskType.RETRIEVAL_QUERY,
};

/** The ai_call_log task for each embedding type: documents are vocab text (the worker), queries are the user's search text. */
const CALL_TASK_MAP: Record<EmbeddingTaskType, EmbeddingCallTask> = {
    RETRIEVAL_DOCUMENT: EMBEDDING_CALL_TASK.VOCAB_EMBEDDING,
    RETRIEVAL_QUERY: EMBEDDING_CALL_TASK.VOCAB_SEARCH_EMBEDDING,
};

/** Only the Gemini SDK makes embedding calls, so every row names gemini. */
const EMBEDDING_LOG_PROVIDER = 'gemini';

// EmbedContentRequest in @google/generative-ai@0.24.1's .d.ts does not
// declare outputDimensionality, even though the REST API accepts it (Gemini
// docs: MRL truncation, 128-3072). Verified in the installed SDK that the
// request object is passed straight through and JSON.stringify'd as-is
// (formatEmbedContentInput / embedContent in
// node_modules/@google/generative-ai/dist/index.js), so the extra field is
// sent over the wire despite not being declared in the type.
type EmbedContentRequestWithDimensionality = EmbedContentRequest & { outputDimensionality?: number };

type EmbedBreaker = CircuitBreaker<[string, EmbeddingTaskType, AbortSignal | undefined], number[]>;

@Injectable()
export class EmbeddingProvider implements IEmbeddingProvider {
    private readonly genAI: GoogleGenerativeAI;

    /**
     * One breaker per model, created on first use. Separate from Qdrant's: the two services fail independently, and a shared breaker
     * would let one outage block the other. A failing model opens only its own circuit, so the serving model keeps answering searches.
     *
     * Matters most on the search path — `searchSemantic` calls this while a user
     * waits, so without a breaker a Gemini outage hangs every request until the
     * HTTP timeout. Open-circuit rejections carry `code: 'EOPENBREAKER'`, which
     * callers use to degrade instead of erroring.
     */
    private readonly breakers = new Map<string, EmbedBreaker>();

    public constructor(
        private readonly callLog: AiCallLogService,
        private readonly logger: LoggerService,
        private readonly gate: AiCallGateService,
    ) {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            throw new Error('GEMINI_API_KEY environment variable is required');
        }
        this.genAI = new GoogleGenerativeAI(apiKey);
    }

    /**
     * Embeds one text with the given model and writes one ai_call_log row, whatever the outcome. The deadline aborts the Gemini request
     * too, so a call the caller has given up on does not keep running.
     */
    public async embed(text: string, taskType: EmbeddingTaskType, spec: EmbeddingModelSpec): Promise<number[]> {
        const startedAt = Date.now();
        let status: AiCallStatus = 'ERROR';
        try {
            const breaker = this.breakerFor(spec);
            // Takes a gate permit and an RPM slot, like every other provider call, so the global limits cover embeddings too.
            // The wait for them is outside the call timeout, as in AiTaskRunner.
            const vector = await this.gate.run(EMBED_TIMEOUT_MS, undefined, async () =>
                withAiCallTimeout(async (call) => breaker.fire(text, taskType, call.signal), 'embedding', EMBED_TIMEOUT_MS),
            );
            status = 'OK';
            return vector;
        } catch (error: unknown) {
            status = classifyAiCallError(error);
            throw error;
        } finally {
            this.callLog.record({
                task: CALL_TASK_MAP[taskType],
                provider: EMBEDDING_LOG_PROVIDER,
                model: spec.model,
                status,
                latencyMs: Date.now() - startedAt,
            });
        }
    }

    private breakerFor(spec: EmbeddingModelSpec): EmbedBreaker {
        const existing = this.breakers.get(spec.key);
        if (existing) {
            return existing;
        }

        const breaker: EmbedBreaker = new CircuitBreaker(
            async (text: string, taskType: EmbeddingTaskType, signal: AbortSignal | undefined) => this.callGemini(spec, text, taskType, signal),
            BREAKER_OPTIONS,
        );
        breaker.on('open', () => this.logger.warn(`Gemini embedding circuit opened for ${spec.key} — failing fast until it half-opens`));
        breaker.on('close', () => this.logger.info(`Gemini embedding circuit closed for ${spec.key}`));
        this.breakers.set(spec.key, breaker);
        return breaker;
    }

    private async callGemini(spec: EmbeddingModelSpec, text: string, taskType: EmbeddingTaskType, signal: AbortSignal | undefined): Promise<number[]> {
        try {
            const model = this.genAI.getGenerativeModel({ model: spec.model });

            const request: EmbedContentRequestWithDimensionality = {
                content: { role: 'user', parts: [{ text }] },
                taskType: TASK_TYPE_MAP[taskType],
                outputDimensionality: spec.dimensions,
            };
            const requestOptions: SingleRequestOptions = { signal };

            const result = await model.embedContent(request, requestOptions);

            if (!result.embedding?.values?.length) {
                throw new Error('No embedding values received from model');
            }

            return result.embedding.values;
        } catch (error: unknown) {
            // Only the error name is logged. An error message can quote the text that was sent, such as a search query.
            const name = error instanceof Error ? error.name : 'unknown';
            this.logger.error(`Error embedding content (taskType=${taskType}, error=${name})`);
            throw error;
        }
    }
}
