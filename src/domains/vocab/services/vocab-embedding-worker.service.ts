import { EMBEDDING_MODELS, embeddingSpecId } from '@/domains/ai/constants';
import { EmbeddingModelStateService, type EmbeddingModelState } from '@/domains/ai/services/embedding-model-state.service';
import { isAiRateLimitError } from '@/domains/ai/utils/ai-rate-limit.util';
import { captureSentryException, LoggerService } from '@/shared';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { EmbeddingProvider } from '../../ai/providers/embedding.provider';
import { ClaimedVocab, VocabEmbeddingRepository } from '../repositories';
import { buildEmbeddingText } from '../utils/build-embedding-text.util';
import { planEmbedding } from '../utils/embedding-plan.util';
import { toVocabPointId } from '../utils/vocab-point-id.util';
import { QdrantService } from './qdrant.service';

const WORKER_CONFIG = {
    /** Safety net. CDC shortens latency; this bounds it when CDC is down. */
    intervalMs: 30_000,
    /** Coalesces a burst of CDC webhooks (e.g. a CSV import) into one scan. */
    wakeDebounceMs: 2_000,
    batchSize: 20,
    seedBatchSize: 500,
    orphanBatchSize: 500,
    perItemDelayMs: 300,
    /** Backoff grows 1m, 2m, 4m... so a poison row cannot hold the queue head. */
    retryBaseMs: 60_000,
    maxRetryMs: 6 * 60 * 60 * 1000,
    /** gemini-embedding-001 accepts 2048 tokens; ~4 chars/token, kept conservative. */
    maxTextLength: 6_000,
};

/** The two models of one tick, with the spec ids the rows are stored under. Read once per tick. */
interface TickModels {
    state: EmbeddingModelState;
    servingSpecId: string;
    targetSpecId: string;
}

/** What one claimed batch did. `aborted` means a rate limit or an open breaker stopped it early. */
interface BatchResult {
    claimed: number;
    aborted: boolean;
}

type ItemOutcome = 'embedded' | 'skipped' | 'failed' | 'aborted';

@Injectable()
export class VocabEmbeddingWorkerService implements OnModuleDestroy {
    // HOSTNAME is the pod name, so two replicas never share a lease owner id.
    private readonly instanceId = process.env.INSTANCE_ID || process.env.HOSTNAME || `pid-${process.pid}`;
    private wakeTimer?: NodeJS.Timeout;
    private stopped = false;
    private processing = false;

    public constructor(
        private readonly repository: VocabEmbeddingRepository,
        private readonly embeddingProvider: EmbeddingProvider,
        private readonly qdrantService: QdrantService,
        private readonly logger: LoggerService,
        private readonly embeddingModels: EmbeddingModelStateService,
    ) {}

    @Interval('vocab-embedding-worker', WORKER_CONFIG.intervalMs)
    private tick(): void {
        if (process.env.VOCAB_EMBEDDING_ENABLED === 'false') {
            return;
        }
        void this.run().catch((error: unknown) => {
            this.logger.error(`Vocab embedding worker failed: ${toMessage(error)}`);
            captureSentryException(error, { tags: { 'job.name': 'vocab-embedding-worker' } });
        });
    }

    public onModuleDestroy(): void {
        this.stopped = true;
        if (this.wakeTimer) {
            clearTimeout(this.wakeTimer);
        }
    }

    /**
     * Called by the CDC webhook. Debounced: a 5,000-row CSV import fires thousands
     * of webhooks, and this collapses them into a single scan.
     *
     * Carries no information about *what* changed — the worker's own SQL decides
     * that. This is only a "scan sooner" signal, which is why CDC being down costs
     * latency and nothing else.
     */
    public requestWake(): void {
        if (this.stopped || process.env.VOCAB_EMBEDDING_ENABLED === 'false') {
            return;
        }
        if (this.wakeTimer) {
            clearTimeout(this.wakeTimer);
        }
        this.wakeTimer = setTimeout(() => this.tick(), WORKER_CONFIG.wakeDebounceMs);
    }

    private async run(): Promise<void> {
        // Node is single-threaded, so this check is atomic within one process.
        // Across pods, the DB lease in claimDue() is what prevents duplicate work.
        if (this.stopped || this.processing) {
            return;
        }
        this.processing = true;
        try {
            // One read per tick: every row in this tick is embedded under the same pair of models.
            const models = toTickModels(await this.embeddingModels.getState());
            await this.pruneDeleted();
            await this.repository.seedMissingState(WORKER_CONFIG.seedBatchSize);
            const batch = await this.embedDueBatch(models);
            await this.advanceBuild(models, batch);
        } finally {
            this.processing = false;
        }
    }

    /**
     * State rows outlive their vocab on purpose (no FK), so a deleted vocab leaves
     * a tombstone this anti-join finds in milliseconds — no Qdrant scroll needed.
     * Its point is removed from every registry collection, not only the one being built.
     */
    private async pruneDeleted(): Promise<void> {
        const orphanIds = await this.repository.findOrphans(WORKER_CONFIG.orphanBatchSize);
        if (orphanIds.length === 0) {
            return;
        }

        const pointIds = orphanIds.map(toVocabPointId);
        for (const spec of EMBEDDING_MODELS) {
            await this.qdrantService.deleteByIds(spec, pointIds);
        }
        await this.repository.deleteState(orphanIds);
        this.logger.info(`Vocab embedding worker: pruned ${orphanIds.length} orphaned points`);
    }

    private async embedDueBatch(models: TickModels): Promise<BatchResult> {
        const claimed = await this.repository.claimDue(WORKER_CONFIG.batchSize, this.instanceId, models.targetSpecId);
        if (claimed.length === 0) {
            return { claimed: 0, aborted: false };
        }

        let embedded = 0;
        let skipped = 0;
        let aborted = false;

        for (let index = 0; index < claimed.length; index += 1) {
            const vocab = claimed[index];

            if (this.stopped) {
                await this.repository.releaseLease(claimed.slice(index).map((row) => row.vocabId));
                aborted = true;
                break;
            }

            const outcome = await this.processOne(vocab, models);

            if (outcome === 'embedded') {
                embedded += 1;
            } else if (outcome === 'skipped') {
                skipped += 1;
            } else if (outcome === 'aborted') {
                // Rate limited or breaker open: hand the rest back so a later tick retries.
                await this.repository.releaseLease(claimed.slice(index + 1).map((row) => row.vocabId));
                aborted = true;
                break;
            }
        }

        if (embedded > 0 || skipped > 0) {
            this.logger.info(`Vocab embedding worker: embedded ${embedded}, skipped ${skipped} of ${claimed.length} claimed`);
        }
        return { claimed: claimed.length, aborted };
    }

    /**
     * Moves a build forward. A full batch that ran clean means more rows are probably due, so the next tick comes soon. A short batch
     * means the queue is nearly empty, which is the moment to check whether every row is built. Only when nothing is pending does the
     * target become the serving model. A rate limit leaves the check for a later tick.
     */
    private async advanceBuild(models: TickModels, batch: BatchResult): Promise<void> {
        if (models.servingSpecId === models.targetSpecId || batch.aborted) {
            return;
        }

        if (batch.claimed === WORKER_CONFIG.batchSize) {
            this.requestWake();
            return;
        }

        const progress = await this.repository.countBuildProgress(models.targetSpecId);
        if (progress.pending > 0) {
            return;
        }

        const promoted = await this.embeddingModels.promote(models.state);
        if (promoted) {
            this.logger.info(`Vocab embedding worker: build finished, ${models.state.target.key} now serves search`);
        }
    }

    private async processOne(vocab: ClaimedVocab, models: TickModels): Promise<ItemOutcome> {
        try {
            const text = buildEmbeddingText(vocab.textSource, vocab.textTargets).normalize('NFC');

            // Empty text can never embed. Remove any point it had, so search cannot return it, then record the version so the row
            // stops being due instead of failing forever behind exponential backoff.
            if (text.length === 0) {
                await this.removePoints(vocab.vocabId);
                await this.repository.markEmptied(vocab.vocabId, vocab.sourceVersion, models.targetSpecId);
                return 'skipped';
            }

            const truncated = text.slice(0, WORKER_CONFIG.maxTextLength);
            const hash = createHash('sha256').update(truncated).digest('hex');
            const plan = planEmbedding(
                { textHash: hash, contentHash: vocab.contentHash, embeddingSpec: vocab.embeddingSpec },
                { servingSpecId: models.servingSpecId, targetSpecId: models.targetSpecId },
            );

            // Skip only when neither the text nor the target model changed. A moved folder is a payload field, so it is written in
            // place, with no embedding call.
            if (plan.action === 'skip') {
                await this.syncFolder(vocab, models);
                await this.repository.markUnchanged(vocab.vocabId, vocab.sourceVersion, models.targetSpecId);
                return 'skipped';
            }

            // Embed every model this row needs before the first write. A failure then leaves no half-written row, and the row stays due.
            const servingVector = plan.embedServing ? await this.embeddingProvider.embed(truncated, 'RETRIEVAL_DOCUMENT', models.state.serving) : undefined;
            const targetVector = plan.embedTarget ? await this.embeddingProvider.embed(truncated, 'RETRIEVAL_DOCUMENT', models.state.target) : undefined;

            const pointId = toVocabPointId(vocab.vocabId);
            const payload = { vocabId: vocab.vocabId, userId: vocab.userId, languageFolderId: vocab.languageFolderId };
            if (servingVector) {
                await this.qdrantService.upsert(models.state.serving, pointId, servingVector, payload);
            }
            if (targetVector) {
                await this.qdrantService.upsert(models.state.target, pointId, targetVector, payload);
            }

            await this.repository.markEmbedded(vocab.vocabId, vocab.sourceVersion, hash, models.targetSpecId);
            await sleep(WORKER_CONFIG.perItemDelayMs);
            return 'embedded';
        } catch (error) {
            if (isAiRateLimitError(error) || isBreakerOpen(error)) {
                this.logger.warn(`Vocab embedding worker: backing off (${toMessage(error)})`);
                await this.repository.releaseLease([vocab.vocabId]);
                return 'aborted';
            }

            const attempt = await this.repository.getAttempt(vocab.vocabId);
            const backoffMs = Math.min(WORKER_CONFIG.retryBaseMs * 2 ** attempt, WORKER_CONFIG.maxRetryMs);
            await this.repository.markFailed(vocab.vocabId, toMessage(error), attempt, backoffMs);
            this.logger.error(`Vocab embedding worker: vocab ${vocab.vocabId} failed (attempt ${attempt + 1}): ${toMessage(error)}`);
            return 'failed';
        }
    }

    /**
     * Writes the current folder into the payload of each collection that holds the point. The vector stays, so no embedding call is
     * spent. The target always holds the point, because the row is built under it. The serving point is updated too when it is another model.
     */
    private async syncFolder(vocab: ClaimedVocab, models: TickModels): Promise<void> {
        const pointId = toVocabPointId(vocab.vocabId);
        const payload = { languageFolderId: vocab.languageFolderId };

        await this.qdrantService.setPayload(models.state.target, pointId, payload);
        if (models.servingSpecId !== models.targetSpecId) {
            await this.qdrantService.setPayload(models.state.serving, pointId, payload);
        }
    }

    /** Deletes the vocab's point from every registry collection. Deleting a missing point is a no-op, so repeating this is safe. */
    private async removePoints(vocabId: string): Promise<void> {
        const pointId = toVocabPointId(vocabId);
        for (const spec of EMBEDDING_MODELS) {
            await this.qdrantService.deleteByIds(spec, [pointId]);
        }
    }
}

function toTickModels(state: EmbeddingModelState): TickModels {
    return {
        state,
        servingSpecId: embeddingSpecId(state.serving),
        targetSpecId: embeddingSpecId(state.target),
    };
}

function toMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * opossum tags open-circuit rejections with `code: 'EOPENBREAKER'`
 * (verified in node_modules/opossum/lib/circuit.js). Matching the code rather
 * than the message survives a wording change upstream.
 */
function isBreakerOpen(error: unknown): boolean {
    return error instanceof Error && (error as NodeJS.ErrnoException).code === 'EOPENBREAKER';
}

async function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
