export const VOCAB_TRAINER_AI_CONFIG = {
    AI_CALL_TIMEOUT_SECONDS: 30,
    // Multiple-choice generation is slower than other steps (prod model can take over 30s), so it gets its own cap.
    MULTIPLE_CHOICE_CALL_TIMEOUT_SECONDS: 90,
    // Each AI step has its own cap. The audio job's download, transcribe and evaluate steps share one budget: JOB_TIMEOUT_SECONDS
    // minus JOB_FINISH_MARGIN_SECONDS, so the job ends before Bull's timeout (see remainingJobBudgetMs in ai-job.util.ts).
    AI_EVALUATION_CALL_TIMEOUT_SECONDS: 120,
    JOB_FINISH_MARGIN_SECONDS: 10,
    JOB_TIMEOUT_SECONDS: 150,
    MAX_BACKOFF_SECONDS: 60,
    MAX_RETRY_ATTEMPTS: 3,
    SAFETY_BUFFER_SECONDS: 60,
} as const;

export const VOCAB_TRAINER_JOB_LOCK_TTL_SECONDS =
    VOCAB_TRAINER_AI_CONFIG.MAX_RETRY_ATTEMPTS * (VOCAB_TRAINER_AI_CONFIG.AI_CALL_TIMEOUT_SECONDS + VOCAB_TRAINER_AI_CONFIG.MAX_BACKOFF_SECONDS) +
    VOCAB_TRAINER_AI_CONFIG.SAFETY_BUFFER_SECONDS;

export const VOCAB_TRAINER_QUEUE_NAMES = [
    'multiple-choice-generation',
    'fill-in-blank-choice-generation',
    'fill-in-blank-evaluation',
    'audio-evaluation',
    'dialogue-generation',
] as const;

export type VocabTrainerQueueName = (typeof VOCAB_TRAINER_QUEUE_NAMES)[number];
