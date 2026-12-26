import { TrainerMode, VocabTrainer } from '@prisma/client';

/**
 * True when the words of a test cannot change: a Classic test that was already submitted. Every Classic exam submit sets
 * `lastExamSubmittedAt`, including multiple choice, which writes no attempt row. FSRS tests keep their words (their
 * progress is per word), so they are never locked.
 */
export const isWordsLocked = (trainer: Pick<VocabTrainer, 'mode' | 'lastExamSubmittedAt'>): boolean => trainer.mode === TrainerMode.CLASSIC && Boolean(trainer.lastExamSubmittedAt);
