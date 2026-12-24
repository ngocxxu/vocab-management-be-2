/**
 * Every kind of AI call the app makes. A task can have its own provider and model: the system config
 * `ai.task.<task>` with the value `{ "provider": "...", "model": "..." }`. Without one, the task uses the defaults.
 */
export const AI_TASK = {
    CHAT: 'chat',
    AUDIO_TRANSCRIPTION: 'audio-transcription',
    TRANSLATION_EVALUATION: 'translation-evaluation',
    VOCAB_TRANSLATION: 'vocab-translation',
    MULTIPLE_CHOICE_GENERATION: 'multiple-choice-generation',
    FILL_IN_BLANK_CHOICE_GENERATION: 'fill-in-blank-choice-generation',
    FILL_IN_BLANK_GRADING: 'fill-in-blank-grading',
    DIALOGUE_GENERATION: 'dialogue-generation',
    SUBJECT_SUGGESTION: 'subject-suggestion',
} as const;

export type AiTask = (typeof AI_TASK)[keyof typeof AI_TASK];

export const AI_TASK_VALUES: readonly AiTask[] = Object.values(AI_TASK);

export const isAiTask = (value: string): value is AiTask => (AI_TASK_VALUES as readonly string[]).includes(value);

/**
 * The kind picks the defaults a task falls back to when it has no override.
 * `text` uses ai.provider and ai.model. `chat` and `audio` read ai.chat.* and ai.audio.* first.
 */
export type AiTaskKind = 'text' | 'chat' | 'audio';

export const AI_TASK_KIND: Readonly<Record<AiTask, AiTaskKind>> = {
    [AI_TASK.CHAT]: 'chat',
    [AI_TASK.AUDIO_TRANSCRIPTION]: 'audio',
    [AI_TASK.TRANSLATION_EVALUATION]: 'text',
    [AI_TASK.VOCAB_TRANSLATION]: 'text',
    [AI_TASK.MULTIPLE_CHOICE_GENERATION]: 'text',
    [AI_TASK.FILL_IN_BLANK_CHOICE_GENERATION]: 'text',
    [AI_TASK.FILL_IN_BLANK_GRADING]: 'text',
    [AI_TASK.DIALOGUE_GENERATION]: 'text',
    [AI_TASK.SUBJECT_SUGGESTION]: 'text',
};

export const AI_TASK_CONFIG_PREFIX = 'ai.task.';

export const aiTaskConfigKey = (task: AiTask): string => `${AI_TASK_CONFIG_PREFIX}${task}`;
