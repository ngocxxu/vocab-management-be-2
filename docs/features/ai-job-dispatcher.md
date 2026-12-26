# AI job dispatcher: admission, round-robin, cancel and background grading

Decision: `docs/adr/0011-ai-job-dispatcher.md`. Rollout plan: `docs/plans/ai-job-dispatcher.md`. This page describes the behaviour the code must have when the rollout is done.

## Rules

| Rule                                                                                                                                                          | Where it is enforced                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| One lock per trainer and job type. Same trainer and type re-attaches to the running job.                                                                      | `VocabTrainerJobLockService` (key `trainerId` + `jobType`) |
| A user has at most one job running. Other jobs of the user wait in the user's pending list.                                                                   | Dispatcher, `ai:dispatch:running`                          |
| Users take turns (round-robin). A user with a running job is not in the ready list.                                                                           | Dispatcher, `ai:dispatch:ready`                            |
| At most `M` jobs run at the same time, across all users and all AI queues.                                                                                    | Dispatcher, `ai.jobs.maxRunning` (default 4)               |
| At most `N` provider calls are in flight at the same time, across all AI queues. Calls wait in FIFO order.                                                    | Semaphore, `ai.calls.maxConcurrent` (default 6)            |
| Bull `concurrency` on each AI queue is at least `M`. The dispatcher is the only admission control.                                                            | `src/queues/config/queue.config.ts`                        |
| There is no gap between one user's jobs. No `delay` is used for user jobs.                                                                                    | Not used                                                   |
| Cancel removes a queued job, or stops a running job. It deletes the job's evaluation batch cache. Generation batches (per trainer) are kept for the next run. | Cancel endpoint and processors                             |
| Grading results are stored in the database. Bull only keeps the last 100 completed jobs.                                                                      | `vocab_trainer` results and attempt `gradingStatus`        |
| A stuck running entry is released after its TTL. A 30-second tick then dispatches again.                                                                      | Scheduler tick                                             |

## AI queues in scope

| Queue                             | Job                                    | Started by                                             |
| --------------------------------- | -------------------------------------- | ------------------------------------------------------ |
| `multiple-choice-generation`      | Build multiple-choice questions        | Start Exam (no questions yet, or stale after a submit) |
| `fill-in-blank-choice-generation` | Build fill-in-blank (choice) questions | Start Exam (no questions yet, or stale after a submit) |
| `fill-in-blank-evaluation`        | Grade a fill-in-the-blank submit       | Submit Exam                                            |
| `audio-evaluation`                | Grade a translation-audio submit       | Submit Exam                                            |
| `dialogue-generation`             | Build a translation-audio dialogue     | Start Exam (no dialogue yet, or stale after a submit)  |

Not in scope: multiple choice and fill-in-blank choice are scored in the request (synchronous). Flip card and spaced repetition do not call AI.

## Redis keys (proposed)

| Key                                | Type       | Content                                                                                                                             | TTL                                                                         |
| ---------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ai:dispatch:pending:<userId>`     | list       | jobIds waiting for this user                                                                                                        | none (removed when empty)                                                   |
| `ai:dispatch:ready`                | list       | userIds with pending jobs and no running job, in turn order                                                                         | none                                                                        |
| `ai:dispatch:running`              | set        | userIds with a running job (its size is the running job count)                                                                      | none                                                                        |
| `ai:dispatch:running-job:<userId>` | string     | JSON of the running job: jobId, trainer, type, lock token                                                                           | none. A stale entry is freed by the 30 s tick when its trainer lock is gone |
| `ai:generation-failed:<trainerId>` | string     | Set when a generation of the trainer failed for good. The list shows `failed` (Retry) until a new submit of that trainer deletes it | 24 h                                                                        |
| `ai:calls:holders`                 | sorted set | permit id, scored by expiry time                                                                                                    | each permit expires                                                         |
| `ai:calls:waiting`                 | sorted set | waiting ticket, scored by arrival time                                                                                              | removed when granted                                                        |
| `ai:calls:rpm`                     | sorted set | start time of each provider call in the last 60 s                                                                                   | old entries are trimmed on each check                                       |
| `ai:cancel:<jobId>`                | string     | cancel flag                                                                                                                         | 6 hours                                                                     |

All keys use `RedisPrefix.AI` (`ai:`) through `AI_DISPATCH_KEYS`. The trainer lock key is built with `RedisKeyManager.generateKey(RedisPrefix.LOCK, 'vocab-trainer', 'trainer', <trainerId>, <jobType>)`. Admission and release use Lua scripts, so two workers cannot admit two jobs of one user.

## Job states

| State                  | Meaning                                                             | Shown in the Status column as                                                                                |
| ---------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `queued`               | Waiting for the dispatcher (user has a running job, or `M` is full) | `Queued · about X min`                                                                                       |
| `running` (generation) | Batches are running                                                 | `Creating…` before the first batch, then `Generating N%` (N = batches done ÷ total batches, from the server) |
| `running` (evaluation) | Grading is running                                                  | `Grading…`                                                                                                   |
| `completed`            | Questions or grades saved                                           | `Ready` (generation) or `View results` (grading)                                                             |
| `failed`               | Last attempt failed                                                 | `Failed` + `Retry` (generation) or `Grading failed` + `Retry grading` (grading)                              |
| `cancelled`            | User cancelled                                                      | Row returns to idle                                                                                          |
| `unknown`              | Job expired or belongs to another user                              | Row returns to idle                                                                                          |

## Estimate

`estimateSeconds` is an approximation, not a promise:

1. Calls ahead = sum of `estimatedCalls` (`ceil(words / 3)` per job, set by the caller) over the pending jobs queued before this one, plus the `estimatedCalls` of every running job. A running job counts in full, not only the calls left.
2. Average call time = mean of the last 20 OK `latencyMs` values in `ai_call_log`, across all AI tasks. If there is no history, 30 s is used.
3. Estimate = calls ahead × average call time ÷ `N`, rounded up to seconds.

The row shows the estimate only. It does not show a queue position.

## Endpoints

| Method and path                                    | Purpose                                                                 | Change                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `GET /vocab-trainers/:id/exam`                     | Start a generation job when no questions exist                          | Returns `queued` or `running` state, not a 409 for another trainer        |
| `PATCH /vocab-trainers/:id/exam`                   | Submit. Fill-in-the-blank and translation-audio are queued for grading. | Returns at once; FE goes back to the list                                 |
| `GET /vocab-trainers/:id/exam/jobs/:jobId`         | Job status (fallback for missed socket events)                          | Adds `queued` state and `progress: { done, total }`                       |
| `POST /vocab-trainers/:id/exam/jobs/:jobId/cancel` | Cancel a queued or running job                                          | New                                                                       |
| `GET /vocab-trainers` (list)                       | Trainer rows                                                            | Adds `queue` (`state`, `estimateSeconds`, `progress`) and `gradingStatus` |

## Socket events

| Event                   | Payload change                                 |
| ----------------------- | ---------------------------------------------- |
| `*-generation-progress` | Adds `progress: { done, total }` on each batch |
| `*-evaluation-progress` | Adds `queued` state                            |

## Config

| Key                           | Default | Range | Meaning                                                                                                 |
| ----------------------------- | ------- | ----- | ------------------------------------------------------------------------------------------------------- |
| `ai.jobs.maxRunning` (M)      | 4       | 1–20  | Jobs running at once, all users, all AI queues                                                          |
| `ai.calls.maxConcurrent` (N)  | 6       | 1–50  | Provider calls in flight at once                                                                        |
| `ai.calls.maxPerMinute` (RPM) | 20      | 1–600 | Provider calls that may start in any 60-second window. Default matches the OpenRouter free-model limit. |

All three are read from the system config store (`ai.*` keys are system-only; this repo has no admin screen for them). Changes apply to the next dispatch. A value outside its range, or not a number, falls back to the default with a warning. A call over the RPM limit waits; it does not fail.

Provider limits differ. OpenRouter free models: 20 RPM. Gemini, OpenAI and Groq vary by model or tier and are listed in `docs/plans/ai-job-dispatcher.md`, Open questions, item 1.

## Failure and recovery

| Failure                                                            | What happens                                                                                                                                   |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker crashes during a job                                        | The running entry expires. The 30-second tick releases it and dispatches the user's next job.                                                  |
| Redis is unavailable                                               | No job is admitted. Submits fail with a server error.                                                                                          |
| Provider returns an error                                          | Existing retry and rate-limit rules apply per batch. The permit is released first.                                                             |
| User cancels while queued                                          | The entry is removed. The trainer lock is released.                                                                                            |
| User cancels while running                                         | The cancel flag is set. The current call is aborted. Batch cache is deleted. Nothing is written.                                               |
| Two workers see the same running entry                             | Admission uses Lua, so only one wins.                                                                                                          |
| Bull add fails for an admitted job                                 | The job's running slot and trainer lock are freed, and the submitter gets the error. The recorded submit is undone, as before.                 |
| Admission of a job runs on another request, and its Bull add fails | The slot and lock are freed. The original submitter already got success, so its row goes back to idle on the next poll (known gap, see below). |

## Front end

- The row never shows a queue position. Only the estimate.
- Start and Submit redirect to the trainer list. The exam page is not used to wait.
- Cooldown on the browser (`localStorage`) is removed for generation and grading. Flip card and spaced repetition never had it.
- The user guide page is `docs/guide/ai-tests` (en and vi).
- The browser cooldown removal is FE work in `vocab-management-fe-2`. It is not done by the BE change.

## Deviations from the plan (as built)

| Topic                   | Plan said                  | Built                                                                                                                                                                                                                                                                  |
| ----------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Estimate sample         | Last 20 calls for the task | Last 20 OK calls, all AI tasks (the call log is not per task in the query)                                                                                                                                                                                             |
| Running entry TTL       | Refreshed each batch       | No TTL. The tick frees it when its trainer lock is gone                                                                                                                                                                                                                |
| Progress                | Separate key               | Stored in the trainer lock (`refreshLock` with `progress`)                                                                                                                                                                                                             |
| In-flight cancel        | Abort the call             | Abort only in the process that runs the job (AbortController). Other instances stop at the next check: before each batch and before each write                                                                                                                         |
| Dialogue call           | Abortable                  | Not abortable: the dialogue has no batch wrapper. A cancel only stops the write                                                                                                                                                                                        |
| Cancelled grading       | Not specified              | The attempt is marked `grading_failed` so the user can regrade. No "failed" socket event and no failure notice                                                                                                                                                         |
| Admission race          | Not specified              | If another request admits the submitted job and its Bull add fails, the submitter already got success. The slot and lock are freed, so the job never runs and the row goes idle on the next poll. Fix later: keep the submit's job in the response until it is in Bull |
| Retry of a Bull failure | Not specified              | A job that cannot reach Bull is not retried by the dispatcher. The submitter decides                                                                                                                                                                                   |

## Open items

- The admission race above (rare: two requests of one user at the same moment with a Bull outage).
- Per-process abort is enough for one instance. Multi-instance abort depends on the next check, so a cancelled call can finish its provider call.
