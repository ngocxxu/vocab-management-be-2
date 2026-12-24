# Plan: admin-selectable embedding model

## TL;DR

- **Problem:** the embedding model is fixed in code. Switching it later means a risky manual change.
- **Fix:** the admin picks the model in System > AI. The worker rebuilds the vectors in the background. Search keeps the old model until the rebuild is complete, then switches.
- **Out of scope:** a second model is not added. No paid Gemini calls are made. Nothing is committed. A separate AI usage page is a follow-up.

## Requirements

| #   | Requirement                                            | How the plan meets it                                                                                    | Where                                                                      |
| --- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| R1  | Admin can choose the embedding model in the System tab | Card "Embedding model" in the AI section; select + confirm dialog                                        | FE `AiEmbeddingModelField.tsx`                                             |
| R2  | Admin can switch many times later                      | Model list is a code registry; one entry per model                                                       | BE `embedding-spec.constant.ts`                                            |
| R3  | Search never breaks during a switch                    | `serving` and `target` pointers; promote only at 0 pending                                               | BE `embedding-model-state.service.ts`, `vocab-embedding-worker.service.ts` |
| R4  | Admin sees progress                                    | `GET /config/embedding` returns `progress {total, pending, failing}`; FE polls every 15 s while building | BE `embedding-model-admin.service.ts`; FE `useEmbeddingStatus.ts`          |
| R5  | Admin can cancel a build                               | Set target back to serving                                                                               | BE `setTarget`; FE "Cancel rebuild"                                        |
| R6  | Only admins change it                                  | `RolesGuard` + `ADMIN` on both routes; generic config PUT/DELETE refuse `ai.embedding`                   | BE `embedding-model.controller.ts`, `config.service.ts`                    |
| R7  | Data stays scoped per user                             | Repository queries unchanged (still `userId`-scoped)                                                     | Not changed                                                                |

## Steps

Each step has a "done when" and a "how to verify".

| #   | Step                                | Done when                                                        | How to verify                                                       | Status |
| --- | ----------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------- | ------ |
| 1   | Model registry and spec id          | One registry entry; spec id includes collection                  | BE typecheck; Jest runs for vocab and ai                            | Done   |
| 2   | Per-model Qdrant and provider calls | Every Qdrant method takes a spec; breaker per spec key           | BE typecheck + Jest (vocab, ai providers)                           | Done   |
| 3   | Config CAS and managed-key guard    | `ai.embedding` only changes through CAS; generic routes give 400 | `config.repository.spec.ts`, `config.service.spec.ts`               | Done   |
| 4   | State service (serving/target)      | `setTarget` and `promote` follow the rules                       | `embedding-model-state.service.spec.ts`                             | Done   |
| 5   | Worker rewrite (blue/green)         | Pending rows drive promote; edits during build embed both models | `vocab-embedding-worker.service.spec.ts` (17 tests)                 | Done   |
| 6   | Semantic search reads serving       | Query vector and search use serving model                        | `vocab.service.semantic-model.spec.ts`                              | Done   |
| 7   | Admin API                           | `GET`/`PUT /config/embedding` with admin guard                   | `embedding-model.controller.spec.ts`, `route-role-coverage.spec.ts` | Done   |
| 8   | FE card, actions, polling           | Select, confirm, progress, cancel, error states                  | FE `check:types`, `pnpm lint` (0 errors), vitest (315 tests)        | Done   |
| 9   | Docs: ADR, runbook, glossary        | ADR 0010, runbook section, glossary terms exist                  | Read the files; links resolve                                       | Done   |
| 10  | Browser check of the card           | Card works in a real browser                                     | Not run (no browser session)                                        | Open   |
| 11  | Real rebuild on a dev DB            | Rebuild runs and promotes                                        | Not run (needs paid Gemini calls, see Q1)                           | Open   |

## NOT changed

- No DB migration. `ai.embedding` lives in the existing system config table.
- No new Gemini calls were made. No measurement of the threshold on real traffic.
- No second model is registered. The default entry keeps its values.
- Old Qdrant collections are not deleted.
- No changes to the existing AI usage block layout or to other AI settings.
- Nothing committed, pushed, or PR'd.

## Verified

| Check                                     | Result                                                               |
| ----------------------------------------- | -------------------------------------------------------------------- |
| BE `npx tsc --noEmit`                     | Exit 0                                                               |
| BE `pnpm lint`                            | Exit 0                                                               |
| BE `pnpm test` (full)                     | 173 suites passed, 17 skipped (need DB), 0 failed; 1434 tests passed |
| FE `pnpm check:types`                     | Exit 0                                                               |
| FE `pnpm lint`                            | 0 errors, 157 existing warnings (none in changed files)              |
| FE vitest (libs, actions, features/admin) | 33 files, 315 tests passed                                           |
| FE en/vi locale keys                      | Same key set                                                         |

## Not verified (say so before relying on it)

- Qdrant `set_payload` on a point that does not exist. The skip path assumes the point exists.
- Gemini latency, quota, and rate limits under a full rebuild.
- Cost of the first deploy re-embed (depends on row count; not counted).
- The 0.62 threshold was measured on a small sample only.
- The card in a real browser.

## Open questions

| #   | Question                                                                                                                     | Default if no answer          |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Q1  | Approve a paid measurement of about 1,200 embedding calls? (Agent estimate under $0.01; pricing not checked.)                | Not run                       |
| Q2  | Which second model? First pick: `gemini-embedding-001` at 1536 dims (no API change, 2x storage). Threshold must be measured. | Only the default model        |
| Q3  | Cancel and switch-back re-embed every row. Accept with a warning, or add per-model state?                                    | Accept with a warning         |
| Q4  | Failing rows block promote. Keep blocking, or add "switch anyway"?                                                           | Keep blocking                 |
| Q5  | Accept one-time re-embed on first deploy?                                                                                    | Accept, after cost check      |
| Q6  | Each edit during a build costs 2 embedding calls. Accept?                                                                    | Accept                        |
| Q7  | Poll interval for progress (now 15 s).                                                                                       | 15 s                          |
| Q8  | When to delete old Qdrant collections?                                                                                       | Manual, after rollback window |
| Q9  | How many worker replicas?                                                                                                    | One (as today)                |
