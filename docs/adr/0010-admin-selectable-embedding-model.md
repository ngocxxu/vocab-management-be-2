# Admin-selectable embedding model with a serving/target rebuild

Status: implemented, not committed (branch `ngocxxu/chat-tool-compaction`).

## Context

The admin wants to switch the embedding model later, and may switch more than once. Vectors from two models are not comparable, and a Qdrant collection has fixed dimensions. Changing the model in place would make search return mixed or wrong results while the rows are re-embedded.

## Decision

- **Models are code.** `EMBEDDING_MODELS` (`src/domains/ai/constants/embedding-spec.constant.ts`) is the registry. One entry is one vector space: model, dimensions, Qdrant collection, and a measured score threshold. The admin can only pick a registry key.
- **Two pointers in one config row.** `ai.embedding = { serving, target }` lives in the existing system config table.
    - `serving` is the model semantic search reads.
    - `target` is the model the worker builds.
- **Promote only when built.** The worker embeds rows into `target`. `serving` becomes `target` only when zero rows are pending for `target`. The old collection is kept until someone deletes it by hand.
- **Compare-and-set on change.** A target change is a CAS on the config row. Two admins writing at once get a conflict (409), not a lost update.
- **Edits during a build cost two embeddings.** While `serving !== target`, a changed row is embedded into both models, so search sees the edit at once.
- **Cancel is a target change.** Setting `target` back to `serving` stops the build. Search never changed.
- **One entry point.** The generic `PUT`/`DELETE /config/system/:key` refuse `ai.embedding` with 400. Only `/config/embedding` changes it.
- **Per-row state holds one spec id.** `embeddingSpec` on `vocab_embedding_state` is the spec id the row was last embedded into. `embeddingSpecId(spec) = model:dimensions:collection`. The table has no foreign key, so tombstones for deleted vocabs outlive them.

## Alternatives rejected

- **In-place re-embed.** Search would mix models during the rebuild. Rejected.
- **Per-model state rows.** Each model keeps its own state, so cancel and switch-back are free. Rejected for now: it needs a migration and more worker code. Cost: cancel and switch-back re-embed every row. Tracked as an open question.
- **Env var switch.** Needs a redeploy for every change. The admin wants a UI.

## Consequences

- **First deploy re-embeds everything once.** The spec id changes from `gemini-embedding-001:768` to `gemini-embedding-001:768:vocab_embeddings`. Every row becomes stale. Cost: one Gemini call per vocab row. Estimate it before deploy.
- **A row that keeps failing blocks promote.** `serving` does not flip while a row is pending. The admin must fix the row or accept a stuck build. Today there is no "switch anyway" button.
- **Old collections are not deleted.** Deleting one is a manual step, after the rollback window closes.
- **Thresholds are per model.** A new entry is listed only after its threshold is measured.
- **Qdrant collections are write-once per name.** Never reuse a collection name for a different model.

## Related

- Runbook: `docs/features/semantic-search.md`, section "Switching the embedding model".
- Plan and open questions: `docs/plans/embedding-model-switch.md`.
- Terms: `GLOSSARY.md`, "Serving model", "Target model", "Build", "Promote".
