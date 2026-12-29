# Feature workflows

Traces of how requests flow through controller → service → repository → queue → socket. Written against an earlier code state: confirm class names with grep before relying on one. Auth flows are omitted (Auth0 rewrote them); see the ADRs in `docs/adr/`.

### Vocab CRUD

**Create Vocab**

```
POST /vocabs
→ VocabController.create()
→ VocabService.create()
  → PlanQuotaService.checkQuota() [enforce plan limits]
  → VocabRepository.create() [Prisma transaction]
    → If relatedWords provided: VocabRelatedWordRepository.createMany() in same tx
    → If textTargets empty: VocabTranslationProducer.enqueue() [async AI translation]
  → VocabRepository.clearListCaches() [Redis invalidation]
  → VocabMapper.toResponse()
→ returns VocabDto
```

**Async AI Translation (triggered on create if no textTarget)**

```
VocabTranslationProducer → Bull [VOCAB_TRANSLATION queue]
→ VocabTranslationProcessor.processVocabTranslation()
  → AiService.translateVocab() → Gemini API
  → VocabRepository.updateTextTargets()
  → VocabRepository.clearListCaches()
[No real-time push — FE polls or re-fetches vocab]
```

**Generate Text Target on Demand (AI, real-time)**

```
POST /vocabs/generate/text-target
→ VocabController.generateTextTarget()
→ VocabGenerateTextTargetProducer.queueVocabGenerateTextTarget()
→ returns GenerateTextTargetJobDto { jobId } immediately (HTTP 202)

[Bull processes async]
→ VocabGenerateTextTargetProcessor.processVocabGenerateTextTarget()
  → AiService.translateVocab()
  → NotificationGateway.emitVocabGenerateTextTargetResult() [WebSocket]
FE listens on WebSocket event: vocab-generate-text-target-result
```

**CSV Import**

```
POST /vocabs/import/csv (multipart/form-data)
→ VocabController.importCsv()
  → CsvParserUtil.validateCsvHeaders() [check required: textSource, textTarget]
  → CsvParserUtil.parseCsvBuffer() [parse rows]
→ VocabService.importFromCsv()
  → Batch 20 rows at a time (hardcoded)
  → Each batch: upsert vocabs in Prisma transaction
  → VocabRepository.clearListCaches()
→ returns CsvImportResponseDto { created, updated, failed }
Gotcha: batch=20 is hardcoded — large files risk transaction timeout
```

**CSV Export**

```
GET /vocabs/export/csv
→ VocabController.exportCsv()
→ VocabService.exportToCsv()
  → VocabRepository.findAll() with query filters
  → CsvParserUtil.buildCsvBuffer()
→ StreamableFile (Content-Disposition: attachment)
```

**Related Words Upsert**

```
PUT /vocabs/:id/related-words
→ VocabRelatedWordService.upsertRelatedWords()
  → Validate no self-reference, no duplicate linkedVocabId
  → VocabRelatedWordRepository.replaceAll() [delete old + insert new in tx]
→ returns VocabRelatedWordsDto
```

---

### Vocab Statistics / Mastery

```
GET /vocabs/statistics/dashboard  (all sections)
GET /vocabs/statistics/summary
GET /vocabs/statistics/by-subject
GET /vocabs/statistics/progress
GET /vocabs/statistics/problematic
GET /vocabs/statistics/distribution

All route through:
→ VocabMasteryService.get*()
→ VocabRepository (aggregation queries, no heavy caching)
→ Returns pre-mapped DTOs directly in controller
```

---

### Vocab Trainer

**Create Trainer Session**

```
POST /vocab-trainers
→ VocabTrainerService.create()
  → splitVocabIdsIntoTrainers(ids, maxVocabsPerTrainer(mode))  [Classic and FSRS: 30 max]
  → one pick over 30 words → balanced trainers named "<name> (i/n)" (31 words → 16 + 15)
  → VocabTrainerRepository.create() [with vocabAssignments], one row per part
→ returns VocabTrainerDto; over 30 words also returns splitTrainerIds (every part, in order)
```

Word-list rules (shared by create, edit and remove):

- Max 30 words per trainer. Create splits the pick; edit and remove never split.
- Classic not yet submitted: words can change.
- Classic already submitted (`lastExamSubmittedAt` set): words are locked. Any word change → 409.
- FSRS: words can change. Kept words keep their cards and review history; removed words lose their cards.
- Any word change clears the saved questions (`questionAnswers`). The next exam regenerates them.
- An AI job running for the trainer → any word change → 409 (`AiConflictException`).
- A legacy trainer over 30 words may shrink, but cannot grow. Growth past max(30, current count) → 400.
- To add more words after the limit, create a new trainer.
- The DTO field `wordsLocked` (true for a submitted Classic trainer) tells the FE to lock the word picker. Helper: `src/domains/vocab-trainer/utils/word-lock.util.ts`.

**Start Exam (load questions)**

```
GET /vocab-trainers/:id/exam
→ VocabTrainerService.findOneAndExam()
→ If MULTIPLE_CHOICE or FILL_IN_BLANK_CHOICE:
    → If no questions, or the questions are stale (isExamStale: submitted after questionsGeneratedAt): clear questionAnswers (fill-in-the-blank is not covered: see below)
    → AiService.queueMultipleChoiceGeneration() / queueFillInBlankChoiceGeneration() → per-trainer lock → dispatcher → Bull
    → The processor saves questions and sets questionsGeneratedAt, so the next open does not build them again
    → returns trainer with jobId and state (running or queued); questions come via WebSocket
    WebSocket events: multiple-choice-generation-progress / fill-in-blank-choice-generation-progress
    (queued until the user has no running job and fewer than M jobs run; see docs/features/ai-job-dispatcher.md)
    (no 409 for another trainer; the same trainer and type re-attaches to its running job)
→ If FILL_IN_THE_BLANK:
    → Build questions from vocab textSource/textTarget directly (no AI queue)
    → Each question's direction follows the user's Classic setting (GET/PUT /classic-settings, ClassicSettingsService): SOURCE_TO_TARGET asks textSource, TARGET_TO_SOURCE asks textTarget, MIXED draws at random (utils/fill-in-blank-direction.util.ts). A saved set built for another direction is built again on the next exam load, but only while it is not submitted. MIXED keeps a set with both kinds, or a single question; a set of two or more questions that has only one kind is built again, but only while it is not submitted. A submitted fill-in-the-blank set is kept as saved, whatever the setting (Keep set: keepsSubmittedFillInBlank). A submitted set in another shape, or a broken one, is built again.
→ If TRANSLATION_AUDIO:
    → Build dialogue via AiService.generateDialogueForVocabs(), same stale rule as above (isExamStale)
    → returns trainer with dialogue, plus sourceWords (unique English textSource, in assignment order), and dialogueMarks (turnIndex, start, end, word; UTF-16 offsets into the line, end exclusive), and sourceLanguageCode (answer language) and targetLanguageCode (dialogue language), all from buildTranslationAudioExam (utils/translation-audio-exam.util.ts). The languages come from the first vocab, as in the dialogue prompt. Only this GET sets them; findOne does not load vocabs.

List "Start Exam" button: shown when questions exist and are not stale (canOpenSavedQuestions → hasUsableQuestions). A submitted fill-in-the-blank set always counts (Keep set).
Helper: src/domains/vocab-trainer/utils/saved-questions.util.ts. It does not change lastExamSubmittedAt, which grading uses to stop double counts.
```

**Submit Exam**

```
PATCH /vocab-trainers/:id/exam
→ VocabTrainerController.submitExam() routes by questionType:

MULTIPLE_CHOICE:
  → VocabTrainerService.submitMultipleChoice()
    → AiService.getActiveJobForTrainer() [409 when an AI job of this trainer is still running]
    → evaluateMultipleChoiceAnswers() [local scoring]
    → transaction: lockAndFindForUpdate (row lock) → VocabTrainerAttemptService.resolveCountsAsAttempt()
                   → results → VocabTrainerAttemptService.applyAttemptTx() [Pass, fail streak, next reminder, completion]
    → VocabMasteryService.updateMastery() [after commit, best effort]
    → VocabTrainerAttemptService.afterCommit() [completion bell (30 days); completed: hides all the trainer's bells, passed only: hides its reminder bells; never throws]
    (see docs/features/pass-counting.md)

FILL_IN_BLANK_CHOICE:
  → VocabTrainerService.submitFillInBlankChoice()  [synchronous local scoring, like MULTIPLE_CHOICE]

FILL_IN_THE_BLANK:
  → VocabTrainerService.submitFillInBlank()
    → AiService.queueFillInBlankEvaluation() → per-trainer lock; decideAttempt() stores countsAsAttempt + submittedAt in the job → dispatcher → Bull
    → FillInBlankEvaluationProcessor applies the stored answer (a retry with the same submittedAt is a no-op)
    → returns trainer immediately; AI result via WebSocket
    WebSocket event: fill-in-blank-evaluation-progress  (status: evaluating | completed | failed)

TRANSLATION_AUDIO:
  → VocabTrainerService.submitTranslationAudio()
    → AiService.queueAudioEvaluation() → per-trainer lock → dispatcher → Bull
    → returns SubmitTranslationAudioResponseDto immediately; FE goes back to the trainer list (grading state shown in the row)
    WebSocket event: audio-evaluation-progress  (status: evaluating | completed | failed)
    (GUEST role blocked from this type)
```

**Update Trainer / Reminder Settings**

```
PUT /vocab-trainers/:id   (PATCH /vocab-trainers/:id is the same)
→ VocabTrainerService.update()
  → vocabAssignmentIds (when sent and different from the current set): assertWordsEditable() → replaceVocabWords() in one transaction
    → 400 over max(30, current count); 409 when locked or an AI job runs; no splitTrainerIds in the response
    → saved questions cleared; FSRS: new words get cards, kept words keep theirs
  → status, reminderRepeat, reminderLastRemind are ignored (only an exam changes them)
  → reminderSpacingDays (X, 2-30) and reminderMaxRepeat (T, 3-20, not below the Passes earned) are saved (Classic only)
  → reminderDisabled → VocabTrainerReminderService.setRemindersEnabled() [cancel or plan the next reminder; hide reminder bells]

DELETE /vocab-trainers/:id/vocabs/:vocabId  (remove one word)
→ VocabTrainerService.removeVocab()
  → 404 when the word is not in the trainer; assertWordsEditable(count - 1) → 409 when locked or an AI job runs
  → one transaction: delete the word (FSRS cards cascade) and clear the saved questions
  → syncFsrsReminder

PATCH /vocab-trainers/:id/reminder-prompt  { continueReminders }
→ VocabTrainerReminderService.answerReminderPrompt()
  → no prompt pending: trainer unchanged; FSRS: 400
  → true: streak reset; false: setRemindersEnabled(false)

DELETE /vocab-trainers/:id  (and POST /vocab-trainers/bulk/delete, max 100 ids)
→ VocabTrainerService.delete() → VocabTrainerReminderService.onTrainerRemoved()
  → open reminders cancelled, all the trainer's bells hidden (reminder and grading bells)
```

---

#### Cancel AI job

```
POST /vocab-trainers/:id/exam/jobs/:jobId/cancel
→ VocabTrainerService.cancelExamJob()
  → AiService.cancelJob() → AiJobDispatcherService.cancel()
    queued:  removed from the user's pending list, trainer lock released
    running: cancel flag set (ai:cancel:<jobId>), call aborted in this process, evaluation batch cache deleted (generation batches kept)
  → queued audio or fill-in-blank submit: attempt marked grading_failed (regrade possible)
  → returns { outcome: 'queued' | 'running' | 'unknown' }
```

### AI Chat (Agentic)

```
[Chat message sent via WebSocket or HTTP to saveAndEnqueue]
→ ChatService.saveAndEnqueue()
  → Redis: clear cancel flag
  → ChatMessageRepository.create() [save user message]
  → AiChatProducer.addChatJob() → Bull [AI_CHAT queue]
→ returns messageId immediately

[Bull processes async]
→ ChatProcessor.handleChatJob()
  → Check cancel flag in Redis (if set, abort)
  → buildContext() [load user, system prompt, message history]
  → Out-of-scope check: if the AI reply is only the OUT_OF_SCOPE marker
    → save the fixed message in the user's locale + publish done event (no extra AI call)
  → runAgenticLoop():
    → Agentic loop up to N iterations (ADMIN=10, MEMBER=7, GUEST=3)
    → Each iteration: AI generates text or tool call
    → Tool calls handled by McpToolRegistry
    → Stream tokens via RedisPubSubService.publish(CHAT_CHANNELS.token)
    → On complete: save assistant message + publish done event
  → RedisPubSubService → SSE/WebSocket → FE receives streamed response

Cancel flow:
DELETE /chat/history OR cancel signal
→ ChatService.deleteHistory()
  → ChatMessageRepository.deleteAllByUser()
  → Redis: set cancel flag (TTL 300s, CHAT_CANCEL_TTL_SECONDS)
  → AbortControllerRegistry.abort() [cancels in-flight AI call]
```

---

### Reminder & Notification

**Send Reminder**

```
POST /reminders/immediate
→ ReminderService.sendImmediateReminder()
→ EmailReminderProducer.sendReminder() → Bull [EMAIL_REMINDER queue]
→ EmailProcessor → EmailService.sendEmail() [Nodemailer]

POST /reminders/schedule  (one-time delayed)
→ EmailReminderProducer.sendReminder({ delay: delayInMs })

POST /reminders/recurring  (cron)
→ EmailReminderProducer.sendReminder({ repeat: { pattern: cronPattern } })

POST /reminders/cancel
→ EmailReminderProducer.getJob(jobId).remove()
```

**In-App Notification**

```
POST /reminders/immediate/create-notification
→ ReminderService.sendImmediateCreateNotification()
→ NotificationProducer → Bull [NOTIFICATION queue]
→ NotificationProcessor
  → NotificationService.create() [save to DB]
  (no FCM push is sent from this path)

POST /notifications/:id/my/mark-as-read
→ NotificationService.markAsRead(notificationId, userId)

GET /notifications/my/unread-count
→ NotificationService.getUnreadCount(userId)
```

**Trainer Auto-Reminder (reminder_schedule)**

```
Counted exam submit (Classic) → VocabTrainerReminderAfterExamService.syncRemindersAfterExamSubmission()
  → reminder_schedule row, INITIAL, due in the trainer's spacing X (2 days by default)
  → a repeat while an INITIAL is in flight plans nothing (docs/features/pass-counting.md)
FSRS review → FsrsReminderService.sync() → reminder_schedule row, FSRS_DUE, next morning with work due

SchedulerPollerService (every 10s) → claimDueBatch() → Bull [EMAIL_REMINDER queue]
→ EmailProcessor.handleReminderScheduleEmail()
  → ReminderSendGuardService.check()  [trainer gone / reminders off / user inactive: cancelled, not sent]
  → EmailService.sendReminderEmail()
  → markSentIfStillSending()  [only the worker that wins this creates the bell row]
  → ReminderInAppNotificationService.notifySent()
      → NotificationService.create()  [VOCAB_TRAINER / REMIND; data: trainerId, trainerName, questionType, message, kind, scheduleId]
      → NotificationGateway.sendToUser()  [socket event "notification" to room user-<id>]
```

A failure in `notifySent` is logged and sent to Sentry, never retried: the email is already out.

Sockets run through the Redis adapter (`RedisIoAdapter`, WebSocket transport only), so an emit from a worker on one pod reaches a socket held by another pod.

---

### SSE & WebSocket (Real-time Delivery)

**SSE (Server-Sent Events)**

```
GET /sse/events  (long-lived connection)
→ SSEController.connect()
  → SSEService.addConnection(userId, response)
  → keepalive ping every 30s
  → On disconnect: SSEService.removeConnection(userId)
Used for: streaming chat tokens, system events
```

**WebSocket Gateway**

```
NotificationGateway — emits:
  - vocab-generate-text-target-result  (AI text target done)
  - multiple-choice-generation-progress        (generating | completed | failed)
  - fill-in-blank-choice-generation-progress   (generating | completed | failed)
  - fill-in-blank-evaluation-progress          (evaluating | completed | failed)
  - audio-evaluation-progress                  (evaluating | completed | failed)
  Clients must send `join-user-room` after connecting; events emitted before the join are not replayed.

ChatGateway — emits (src/domains/chat/gateway/chat-bot.gateway.ts):
  - message_queued       (message accepted and queued)
  - ai_tool_used         (tool call in progress)
  - ai_confirm_required  (AI asks the user to confirm)
  - ai_done              (AI response complete)
  - ai_error             (error, with retryable flag and code)
  - history_loaded       (chat history page)
```

**Recover a missed progress event**

```
GET /vocab-trainers/:id/exam/jobs/:jobId
→ VocabTrainerService.getExamJobStatus() → AiQueueService.getJobStatus()
→ returns { jobId, status: evaluating | generating | completed | failed | unknown, data?, error? }
  data is the same payload the `completed` event carries (the processor returns it, Bull stores it).
  unknown = job expired, or it belongs to another user/trainer.
Used by the FE result pages and exam loader when the socket drops or the event arrives early.
Status also reports `queued` and `progress: { done, total }`. See `docs/features/ai-job-dispatcher.md`.

**Cancel a queued or running job**

```

POST /vocab-trainers/:id/exam/jobs/:jobId/cancel
→ AiQueueService.cancelJob()
→ queued: remove from the user's pending list, release the trainer lock
→ running: set cancel flag, abort the in-flight call, delete the job's evaluation batch cache, release the running slot
→ a cancelled job never writes questionAnswers or grading results

```

```

---

### Catalog (Language, Folder, Plan, Subject, WordType)

All catalog domains follow the same CRUD pattern:

```
Controller → Service → Repository (Redis cache read-through) → Prisma

Cache keys: RedisPrefix.<DOMAIN>:list:<filter> / :id:<id>
Invalidation: clearListCaches() / clearCacheById() after mutations

Special — Subject AI generation:
POST /subjects/generate (or via queue)
→ AiSubjectService → subject-generate.processor
  → AiService.generateSubjectSuggestions()
  → SubjectRepository.bulkCreate()
```

---

### Public MCP (external AI clients)

Code: `src/domains/mcp/`. Off unless `MCP_ENABLED=true`; when off, both routes below return 404.

- `GET /.well-known/oauth-protected-resource` (origin root, outside `API_PREFIX`): public metadata naming the Auth0 issuer, the MCP resource URL and `vocab:read` / `vocab:write`.
- `POST <API_PREFIX>mcp`: stateless Streamable HTTP with JSON responses. GET and DELETE answer 405.
- Auth: `McpAuthGuard` verifies an Auth0 access token whose audience is `MCP_RESOURCE_URL` (`AuthTokenService.verifyAccessToken`), then resolves issuer + subject to the User through the Identity table. A missing or bad token gets 401 with `WWW-Authenticate: Bearer resource_metadata=...`. Both routes are `@Public()` for the global guard, which accepts only web-app tokens, so the two token kinds never cross.
- Tools: only tools listed in `PublicMcpToolRegistry` exist over MCP. Each tool declares a required scope; a token without it gets an `insufficient_scope` tool error. Inputs use `z.strictObject` (unknown keys are rejected) and outputs go through `PublicVocabMapper` (no user id, folder id or embedding state). This registry is separate from the chat `McpToolRegistry`.
- Errors are tool results with a stable `error.code` (`invalid_params`, `unknown_tool`, `insufficient_scope`, `response_too_large`, `internal_error`). Causes stay in the log and Sentry.

#### Connect flow (first connect, or after the token expires)

```mermaid
sequenceDiagram
    participant C as Client (ChatGPT / Claude)
    participant S as Vocab API
    participant A as Auth0
    C->>S: GET /.well-known/oauth-protected-resource
    S-->>C: resource, issuer, scopes
    C->>A: Authorize (CIMD client_id, PKCE S256, resource=MCP URL)
    A->>A: Login and consent (vocab:read, vocab:write)
    A-->>C: Authorization code
    C->>A: Exchange code
    A-->>C: Access token (aud = MCP URL) and refresh token
    C->>S: POST /api/v1/mcp (Bearer token)
    S-->>C: tools/call result
```

#### Request guards (every POST to `/mcp`)

```mermaid
flowchart TD
    R[POST /api/v1/mcp] --> E{MCP_ENABLED?}
    E -- no --> N404[404]
    E -- yes --> T{HTTPS, Origin, body size OK?}
    T -- no --> N400[400 / 403 / 413]
    T -- yes --> U{Token valid for MCP audience, identity mapped?}
    U -- no --> N401[401 + WWW-Authenticate]
    U -- yes --> S{Tool scope in token?}
    S -- no --> ISC[insufficient_scope tool error]
    S -- yes --> RUN[Run tool, map output, cap size]
```

#### Token lifetime and revoke

- Access token lifetime is set in the Auth0 API, not in this repo. The docs value is 900 seconds; this value was not checked in code. The backend checks the JWT locally, so an issued token keeps working until it expires even after a revoke.
- Revoking the grant in Auth0 invalidates the refresh token. The client cannot get a new access token, so it must connect again (a new consent).
- Max time a revoked client can still call the endpoint is the access token lifetime set in Auth0 (900 seconds per the Auth0 setting; not checked in code).

### Media Upload

**Cloudinary**

```
GET /cloudinary/upload-signature (roles ADMIN, MEMBER)
→ CloudinaryController → CloudinaryService
→ returns a signature and parameters for a direct upload to Cloudinary
```
