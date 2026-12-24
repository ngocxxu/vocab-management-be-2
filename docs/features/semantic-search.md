# Semantic Search (Vocab Embedding Sync)

## What it is

Cross-language semantic search over vocab: a query embedded with Gemini is matched against vector embeddings of every vocab's `textSource` + `textTargets`, stored in Qdrant Cloud. Keeping those vectors in sync with Postgres is a background worker, not a request-time write — creating or editing a vocab never blocks on an embedding call.

Terminology used below (orphan state/point, stale state/embedding, lease, candidate) is defined in [`GLOSSARY.md`](../../GLOSSARY.md).

## Chat

The AI chatbot reaches semantic search only through the read-only `search_vocab_semantic` tool (`mcp-tool-registry.service.ts`). The model decides when to call it; nothing is retrieved into the prompt up front.

## Why not embed on write

Embedding synchronously on create/update would tie API latency to Gemini's, and a Gemini outage would break vocab creation entirely. Instead, a background worker polls for **stale state** and catches up — see [`docs/adr/0001-cdc-webhook-ignores-payload.md`](../adr/0001-cdc-webhook-ignores-payload.md) for why even the low-latency CDC path (Sequin) only nudges that poll, never writes anything itself.

## Architecture

```mermaid
flowchart LR
    subgraph postgres [Postgres]
        vocab[(vocab / text_target)]
        state[(vocab_embedding_state)]
    end

    sequin[Sequin CDC] -- webhook, payload ignored --> webhook[CdcWebhookController]
    webhook -- requestWake --> worker[VocabEmbeddingWorkerService]
    worker -- "30s poll (fallback)" --> worker

    worker -- "1. pruneDeleted" --> state
    worker -- "2. seedMissingState" --> state
    worker -- "3. claimDue (lease)" --> state
    worker -- textSource/textTargets --> vocab
    worker -- embed --> gemini[Gemini gemini-embedding-001]
    worker -- upsert / delete --> qdrant[(Qdrant Cloud)]

    api[VocabService.searchSemantic] -- embed query --> gemini
    api -- vector search --> qdrant
    api -- "breaker open" --> fallback[substring fallback]
```

## The two-gate check

Deciding whether a vocab needs re-embedding is entirely SQL, computed at claim time (`vocab-embedding.repository.ts`):

1. **`sourceVersion`** (cheap gate) — `GREATEST(vocab.updated_at, MAX(text_target.updated_at)) || ':' || COUNT(text_target.id)`. Catches any edit, add, or delete on the source data. Mismatch → **stale state**.
2. **`contentHash`** (exact gate) — sha256 of the actual text sent to the embedding model. Only recomputed after a stale state is found. Mismatch → **stale embedding**, worth a Gemini call. Match → `markUnchanged`, no API call spent (e.g. editing `grammar` alone bumps `sourceVersion` but never touches the embedded text).

## Claim & lease

`claimDue` runs as two statements, not one `SELECT ... FOR UPDATE` (which Postgres rejects when combined with the `GROUP BY` the fingerprint needs):

1. An unlocked scan produces **candidates** — stale rows, provisionally available.
2. An `UPDATE ... WHERE locked_at IS NULL OR locked_at < now() - 5min` does the real arbitration. Under READ COMMITTED, a second worker blocked on the same row re-evaluates that `WHERE` once the lock frees and finds the lease already taken — only rows actually `RETURNING`ed are this worker's.

The **lease** (`locked_by`/`locked_at`) is ordinary data, not a Postgres row lock — it has to survive the slow embedding call, and a row lock ends at `COMMIT`. A crashed worker's lease simply expires after 5 minutes.

## Retry

A failed embed keeps `sourceVersion` unset so the row stays due, and backs off exponentially up to a 6h ceiling — it never gives up. See [`docs/adr/0002-embedding-retry-unbounded.md`](../adr/0002-embedding-retry-unbounded.md) for why there's no `maxAttempts` here, unlike `ReminderSchedule`.

## Cleanup

- **Orphan state** (vocab deleted, state row remains): found via anti-join in `findOrphans`, run every worker tick. Cheap — no Qdrant scan needed.
- **Orphan point** (Qdrant point remains, state row gone): only possible via manual DB surgery (e.g. `prisma migrate reset` outside this table's normal lifecycle). No automatic reconciler exists yet — `QdrantService.scrollVocabIds()` has the building block but nothing calls it.

## Degraded modes

- **Gemini or Qdrant breaker open** (`opossum`, separate breakers per service so one outage doesn't block the other): `searchSemantic` falls back to a Postgres **substring fallback**; the worker backs off and retries later.
- **Sequin down**: no correctness impact, only latency — the worker's own 30s poll is the fallback trigger.

## Point IDs

Qdrant rejects the app's `cuid` vocab IDs (requires uint64 or UUID), so each point ID is a UUID v5 derived from the vocab's cuid (`vocab-point-id.util.ts`) — deterministic and reproducible, but not reversible. The original `Vocab.id` travels in the point's payload for that reason.

## Locked parameters

Changing any of these requires re-embedding every row, so they're pinned as constants rather than config:

- Vector size: 768 (MRL truncation of `gemini-embedding-001`'s native 3072)
- Embedding text: `textSource` + `textTargets` only — no explanations or examples (`build-embedding-text.util.ts`)
- Distance metric: Cosine

## Switching the embedding model

The admin picks the model in System > AI > Embedding model (`GET`/`PUT /config/embedding`). The worker builds the vectors in the background. Search switches only when the build is complete. See [ADR 0010](../adr/0010-admin-selectable-embedding-model.md).

Two pointers are stored in `ai.embedding`:

- `serving`: the model search reads.
- `target`: the model the worker builds. It becomes `serving` only when zero rows are pending for it (**promote**).

### Add a new model (once per model)

1. Add an entry to `EMBEDDING_MODELS` in `src/domains/ai/constants/embedding-spec.constant.ts`. Use a **new** `collection` name and a **measured** `scoreThreshold`. Never reuse a collection name for another model.
2. Run the tests, then deploy. The key appears in `models` of `GET /config/embedding`. Nothing changes for search yet.
3. Estimate the cost before any paid call: about one Gemini call per vocab row, plus two per edit during the build. Get the owner's OK first.

### Run a switch

1. Admin picks the model and confirms. This is `PUT /config/embedding {"target": "<key>"}`.
2. Watch `GET /config/embedding`. `progress.pending` goes to 0. A `progress.failing` count that stays above 0 means a row keeps failing. Check the worker logs for Gemini quota errors or `EOPENBREAKER`.
3. When `pending` is 0, the worker promotes: `serving` becomes `target`. Run a few semantic searches to check the results.

### Cancel or roll back

- **Cancel** during a build: set `target` back to `serving`. Search keeps the old model. The state tracks one spec per row, so the old collection is rebuilt row by row. Plan for a full re-embed of every row.
- **Roll back** after a promote: the same as a switch to the old key. It re-embeds every row.
- Old collections are not deleted. Delete one by hand only after the rollback window closes.

### Errors you may see

- `Unknown embedding model "<key>"` (400): the key is not in `EMBEDDING_MODELS`.
- `The embedding model setting changed while you were saving. Reload the page and try again.` (409): another admin changed it first.
- `Qdrant collection "<name>" has vector size X, but model "<key>" needs Y.`: the collection was sized for an older model. Use a new collection name.
