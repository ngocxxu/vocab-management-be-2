# AI jobs go through one dispatcher: per-trainer lock, one running job per user, round-robin, global limits

Status: implemented in the BE on branch `ngocxxu/ai-timeout-90s`. Not merged. The FE cooldown removal is not done here. Details and deviations from this plan: `docs/features/ai-job-dispatcher.md`, section "Deviations from the plan".

The AI queues (multiple-choice generation, fill-in-blank-choice generation, fill-in-blank evaluation, audio evaluation, dialogue generation) run on Bull, with a fixed `concurrency` per queue. A user holds one job lock for all of them, so a second trainer gets a 409 while the first one runs. Nothing limits how many AI jobs or calls the whole system runs at once: each AI queue has its own concurrency, so the total is not capped. The browser has a 60-second cooldown on the Start button, but the server does not know about it. This ADR records how admission to the AI queues is decided. The rollout plan is in `docs/plans/ai-job-dispatcher.md`.

## Decision

- **Lock per trainer and job type.** The lock key is `trainerId` plus `jobType`. Submitting the same trainer and type again attaches to the running job. A different trainer of the same user is queued on its own.
- **A dispatcher decides when a job enters Bull.** Every AI job first goes into a per-user pending list in Redis. The dispatcher admits a job only when:
    - the user has no running job (`ai:dispatch:running` does not contain the user), and
    - fewer than `M` jobs are running in total (`ai.jobs.maxRunning`, default 4).
- **Round-robin across users.** Users with pending jobs wait in `ai:dispatch:ready`. The dispatcher takes the first user, admits that user's first pending job, and moves the user to the back of the list when they still have pending jobs. A user with a running job is not in the list.
- **A semaphore caps provider calls.** Every provider call takes one of `N` permits (`ai.calls.maxConcurrent`, default 6), waits in FIFO order when none is free, and releases it in `finally`. Each permit has a TTL, so a crashed process cannot hold one forever.
- **Bull concurrency is at least `M`.** The dispatcher is the only admission control. Bull must not hold a waiting job that the dispatcher has already admitted, because that would break the round-robin order.
- **No gap and no Bull `delay` for user jobs.** The 60-second browser cooldown is removed for generation and grading. The browser cooldown is not a fairness rule.
- **Grading goes through the dispatcher.** After submit, the browser goes back to the trainer list. The row shows the grading state. Results are read from the database, not from Bull.
- **Cancel works while queued or running.** A queued job is removed from its pending list and its trainer lock is released. A running job gets a cancel flag. Its evaluation batch cache is deleted, and the processor does not write results after cancel. Generation batches are cached per trainer, so a cancel keeps them and the next run reuses them. A generation that succeeds clears its trainer batch cache.
- **A 30-second tick recovers stuck state.** The tick releases running entries whose TTL expired, then runs the dispatcher.

## Why

- A lock per user blocks one user's unrelated trainers. A lock per trainer and type keeps the duplicate-submit guard and removes the blocking.
- A Bull `delay` per user spreads one user's starts, but it does not stop one user from holding several slots at once. The running-job cap does.
- Bull has no round-robin and no limit per user. We keep Bull (ADR 0005) and put the admission logic in our own code, in Redis, so the rule can be tested.
- Bull's own `limiter` is per queue, not per user, and gives no fairness. A global semaphore is the only control that limits provider calls across queues.
- Setting Bull concurrency to `M` keeps the dispatcher's order. A smaller Bull concurrency would hold extra jobs in Bull's FIFO and bypass round-robin.
- Storing results in the database (not Bull) means a user can come back later. Bull keeps only the last 100 completed jobs (`removeOnComplete: 100`).

## Alternatives rejected

| Option                                                 | Why not                                                                      |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Keep one lock per user                                 | Blocks a user's second trainer. This is the reported problem.                |
| Bull `delay` per user (gap)                            | Spreads starts but does not cap running jobs. A user can still hold 2 slots. |
| Bull `limiter` on each queue                           | Limits the queue, not a user. No round-robin.                                |
| Migrate to BullMQ groups                               | ADR 0005 keeps Bull. A migration is a separate, larger change.               |
| Cancel other users' queued jobs when a new one arrives | Not needed once the lock is per trainer and admission is round-robin.        |

## Consequences

- Admission state lives in Redis. A Redis outage stops AI jobs from being admitted. This matches the lock today.
- Every AI job type passes one admission point. A bug in the dispatcher affects all of them. Tests must cover the dispatcher before the switch.
- `M` and `N` are global, not per instance. Adding instances does not add capacity unless `M` and `N` are raised.
- A cancelled job can still have one provider call in flight. The call is aborted through its signal. Its tokens are billed for what was generated before the abort.
- Jobs queued before the change are drained under the old rules. The rollout must not change the job payload shape the processors read.

## Not decided here

- Whether the retake countdown (`Retry in`) is a server rule. It is not changed by this ADR.
- Whether `M` and `N` need separate values per queue. The first version uses one value each.
- Fairness weights between users. The first version uses plain round-robin.

## Implementation notes

- The rules above are as built. Three points differ in detail: the wait estimate uses the global latency average, the running entry has no TTL (the tick uses the trainer lock), and a cancel stops an in-flight call only in the process that runs it. The full list is in `docs/features/ai-job-dispatcher.md`.
- A Bull add that fails for an admitted job frees its slot and lock, and the submitter gets the error. One rare gap is open: see "Open items" in the feature doc.
