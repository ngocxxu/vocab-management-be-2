# Plan: AI job dispatcher, per-trainer lock, cancel, and background grading

Status: approved in discussion, not yet implemented. Decisions are recorded in `docs/adr/0011-ai-job-dispatcher.md`. The behaviour is described in `docs/features/ai-job-dispatcher.md`.

## TL;DR

- **Problem.** One user with several trainers can take every AI slot. The lock is per user, so a second trainer cannot queue while the first one runs. There is no cancel. The exam page waits for grading. The 60-second gap is only a browser cooldown, and the server has no real fairness.
- **Fix.**
    1. Lock per trainer and job type.
    2. Each user runs at most 1 job at a time.
    3. A dispatcher starts the next job in round-robin order across users.
    4. Two global limits: `M` jobs running, `N` provider calls in flight (semaphore).
    5. Remove the gap. Show an estimated wait.
    6. Cancel a queued or running job. Delete its batch cache.
    7. Show progress in the Status column. After submit, go back to the list and show grading there.
- **Scope.** All five AI queues.
- **Out of scope.** Provider choice, Bull as the queue library (ADR 0005), pass and reminder rules, FSRS, flip card, and synchronous scoring for multiple choice and fill-in-blank choice.

## Requirements and how this plan meets them

| #   | Requirement (from the discussion)                    | How this plan meets it                                                             |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| R1  | Two trainers of one user can queue at the same time  | Lock key is `trainerId` + `jobType`, not `userId`                                  |
| R2  | Same trainer and type re-attaches to the running job | Lock acquire returns the active job (current behaviour, new key)                   |
| R3  | Max 1 running job per user                           | `ai:dispatch:running` set; a user is admitted only when not in the set             |
| R4  | Fair order across users                              | Round-robin list `ai:dispatch:ready`                                               |
| R5  | Limit total jobs and total provider calls            | `M` (jobs, `ai.jobs.maxRunning`) and `N` (calls, `ai.calls.maxConcurrent`)         |
| R6  | No gap between one user's jobs                       | Gap removed; no Bull `delay`                                                       |
| R7  | Show an estimate, not a position                     | Row shows `Queued · about X min`. No position.                                     |
| R8  | Cancel while queued or running                       | `POST /vocab-trainers/:id/exam/jobs/:jobId/cancel`                                 |
| R9  | Cancel deletes the batch cache                       | Cache keys of that job are removed                                                 |
| R10 | Progress in the Status column                        | `done` / `total` per batch, sent with the list                                     |
| R11 | Grading uses the same dispatcher                     | Evaluation queues go through the dispatcher                                        |
| R12 | After submit, go back to the list                    | FE redirects to the list; row shows `Grading…`; results read from DB               |
| R13 | Scope is all AI queues                               | Five queues listed in the feature doc                                              |
| R14 | Recover from a crashed worker                        | Running entries have a TTL; a 30-second tick releases stale entries and dispatches |
| R15 | No cooldown for generation                           | Browser cooldown (`localStorage`) removed for generation and grading               |

## Steps

Each step lists what is done when it is finished, and how to verify it.

### Backend

| #   | Step                                                                                                                                                                                         | Done when                                                                                                                  | How to verify                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| B1  | Per-trainer lock: change the key in `VocabTrainerJobLockService`; update `isOwner` and `releaseIfOwned` callers in the 5 processors                                                          | Two trainers of one user both queue; the same trainer re-attaches                                                          | Update `ai-queue.service.spec.ts` and `vocab-trainer-job-lock.service` spec                        |
| B2  | Dispatcher core: a pure function for "pick next user" and Lua scripts for admit and release                                                                                                  | Round-robin order, the 1-job cap and the `M` cap hold in every case in the tests                                           | Unit tests for the pure function; integration test on real Redis                                   |
| B3  | All AI producers call the dispatcher instead of Bull directly                                                                                                                                | No AI job reaches Bull without passing the dispatcher                                                                      | Grep for `.add(` in `src/queues/producers` and AI services                                         |
| B4  | Processors call `onJobFinished` once per job (success, final failure, cancel, stale)                                                                                                         | Next job of the user is admitted; running entry is removed once                                                            | Processor specs for each exit path                                                                 |
| B5  | Semaphore `N` around each provider call (in `AiTaskRunner` or the batch runner)                                                                                                              | Never more than `N` calls in flight; the permit is released in `finally`; each permit has a TTL                            | Unit test with concurrent calls; test that a crashed holder's permit expires                       |
| B6  | Set Bull `concurrency` to at least `M` on the AI queues                                                                                                                                      | Bull never holds a waiting job that the dispatcher already admitted                                                        | Check `queue.config.ts` and spec                                                                   |
| B7  | Remove the gap: config keys, `delay` logic and the admin control                                                                                                                             | No `delay` for user jobs; grep finds no gap code                                                                           | Grep and spec                                                                                      |
| B8  | Cancel endpoint: queued (remove the entry, release lock), running (cancel flag, abort the in-flight call, delete batch cache, release running slot)                                          | A cancelled job never writes `questionAnswers` or results                                                                  | Spec for each path; manual test                                                                    |
| B9  | Progress `done`/`total` per batch in the lock value and in the socket event                                                                                                                  | `GET /exam/jobs/:jobId` returns progress                                                                                   | Spec for `runAiBatches` and the status endpoint                                                    |
| B10 | List response includes `queue` (state, estimate, progress) and `gradingStatus`                                                                                                               | Row data matches the state in Redis and DB                                                                                 | Spec for the list endpoint                                                                         |
| B11 | Scheduler tick every 30 seconds: release stale running entries, dispatch                                                                                                                     | A job is not stuck after a worker crash                                                                                    | Test with an expired TTL                                                                           |
| B12 | Config keys `ai.jobs.maxRunning` (M, default 4), `ai.calls.maxConcurrent` (N, default 6) and `ai.calls.maxPerMinute` (RPM, default 20), with validation (integer, M 1–20, N 1–50, RPM 1–600) | Admin changes apply to the next dispatch                                                                                   | Config spec; admin panel check                                                                     |
| B5b | RPM gate: sliding 60-second window in Redis (`ai:calls:rpm`, sorted set by timestamp), checked before each provider call, in the same place as the semaphore                                 | Never more than `ai.calls.maxPerMinute` calls start in any 60-second window; a call over the limit waits, it does not fail | Unit test with a fake clock; burst test: 25 calls in 1 second start at most 20 in the first minute |
| B13 | Docs: ADR 0011, feature doc, feature workflow, glossary                                                                                                                                      | Docs match the code                                                                                                        | Review                                                                                             |

### Frontend

| #   | Step                                                                                                                                              | Done when                                          | How to verify                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
| F1  | Status cell shows: `Queued · about X min`, `Creating…`, `Generating N%` (N from the server's `done`/`total`, see B9), `Ready`, `Failed` + `Retry` | Each state renders; no position is shown           | Vitest for `TrainerBadges` and the list       |
| F2  | Status cell shows grading: `Grading…`, `View results`, `Grading failed` + `Retry grading`                                                         | Results open from the list                         | Vitest and manual test                        |
| F3  | Start and Submit no longer wait on the exam page; they redirect to the list                                                                       | Click stays on the list                            | Vitest for `ExamLauncher` and the submit flow |
| F4  | `Cancel` button for queued and generating rows                                                                                                    | Cancel calls the API; the row updates              | Vitest and manual test                        |
| F5  | Remove the browser cooldown for generation and grading                                                                                            | No `markExamCooldownNow` on generation paths       | Grep and test                                 |
| F6  | User guide page `ai-tests` (en and vi), registered in `nav.ts`                                                                                    | Page appears in the docs sidebar in both languages | Open `/docs/guide/ai-tests` in both locales   |

### Verification of the whole flow

Scenario with users A, B and C, `M = 4`, `N = 6`:

1. A creates trainers X and Y. X starts. Y shows `Queued`.
2. B creates Z. Z starts (B has no running job, and `M` allows it).
3. C creates W. W starts if `M` allows; otherwise W shows `Queued`.
4. When X finishes, the next user in round-robin order is admitted. A's Y is admitted only if A's turn comes up.
5. A cancels Y while queued. The row returns to idle. The lock is released.
6. A cancels X while running. The batch cache for X is deleted. No questions are saved.
7. Kill the worker during a job. Within about 30 seconds the next job of that user is admitted.

## What is NOT changed

- Pass counting, reminder rules and bells (`docs/features/pass-counting.md`).
- FSRS and flip card: no generation, no queue.
- Multiple choice and fill-in-blank choice: scored synchronously, no queue.
- Retake countdown (`Retry in`): still the browser cooldown, not touched here until you decide (open question 3).
- Bull as the queue library (ADR 0005).
- Database schema: results and grading status are already stored. No migration.
- The provider and model selection.

## Open questions

1. **Limits. Decided.** `M = 4`, `N = 6`, and `RPM = 20`. The RPM value is the OpenRouter free-model limit (20 requests per minute, per account). See the provider table below. Paid models on OpenRouter have no hard RPM cap, but upstream providers can still return 429.

| Provider                    | Per-minute limit found                                                                                                  | Status of the number                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| OpenRouter (`:free` models) | 20 RPM. Daily cap: 50/day with under $10 credit, 1,000/day after $10 credit. Buying more credit does not raise the RPM. | Confirmed by OpenRouter docs (via third-party summaries). Official limits page only partly loaded. Check it before shipping. |
| Google Gemini API           | Varies per model. Free tier has RPM, TPM and RPD limits per project.                                                    | Exact numbers are in the AI Studio rate-limit page. Third-party figures (30 and 200 RPM) are not verified.                   |
| OpenAI                      | Tier-based (Free, Tier 1 to 5). Tier rises with spend.                                                                  | Exact per-tier RPM is in the OpenAI Limits page. Not verified here.                                                          |
| Groq                        | Free plan: 10 RPM (one source) or 30 RPM (another). Limits are per model and per organization.                          | Sources conflict. Check console.groq.com/docs/rate-limits.                                                                   |

2. **Retake countdown (`Retry in`). Resolved.** It is a browser cooldown, not a server rule. `ExamResults.tsx` reads `getExamCooldownRemainingSeconds()` from `src/utils/exam-cooldown.ts`, which stores the last click time in `localStorage` (key `play_button_last_click_global`, 60 s). The server has no `retryIn` field. This plan removes the cooldown for generation and grading (R15). The retake button's `Retry in` countdown still uses the same browser cooldown. Whether to remove it too is still open (see Open questions, item 3).
3. **Instance count.** Deploy runs one instance today. The design still works with more, because all state is in Redis. Limits `M` and `N` are then global, not per instance.
4. **Retake countdown (`Retry in`).** Source found: browser `localStorage` cooldown, not a server rule. Decide: remove it for retakes too, or keep it?
5. **Estimate accuracy.** The estimate uses the average of the last 20 calls in `ai_call_log`. Confirm this is enough for the first version.

## Pre-merge checklist

- [x] Code matches the feature doc (keys, states, endpoints, config names). Differences are listed in the feature doc, "Deviations from the plan".
- [ ] FE guide page (en and vi) matches the labels shown in the UI.
- [ ] ADR 0011 status set to Accepted.
- [x] `feature-workflows.md` updated for the new exam start and submit flow.
