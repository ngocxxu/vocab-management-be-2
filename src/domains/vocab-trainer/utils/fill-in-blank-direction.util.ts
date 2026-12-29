import type { FillInBlankDirection } from './classic-settings.schema';
import { QuestionType } from '@prisma/client';
import { isExamStale } from './saved-questions.util';

/**
 * True when a fill-in-the-blank question asks the source word (its answer is a translation). False when it asks a
 * translation (its answer is the source word). MIXED draws at random, one half each, as the questions always did.
 */
export const pickAsksSource = (direction: FillInBlankDirection, random: () => number = Math.random): boolean => {
    if (direction === 'SOURCE_TO_TARGET') {
        return true;
    }

    if (direction === 'TARGET_TO_SOURCE') {
        return false;
    }

    return random() < 0.5;
};

const SAVED_QUESTION_TYPES = ['textSource', 'textTarget'];

/**
 * The question type of each saved question, or null when the value is not a list of fill-in-the-blank questions. A
 * fill-in-the-blank question has a vocabId. A multiple-choice or fill-in-blank-choice question has options and no vocabId,
 * so it is not a fill-in-the-blank set, even when its type reads textSource or textTarget.
 */
const savedQuestionKinds = (questions: unknown): string[] | null => {
    if (!Array.isArray(questions)) {
        return null;
    }

    const kinds: string[] = [];
    for (const question of questions as unknown[]) {
        const item = typeof question === 'object' && question !== null ? question : undefined;
        const type = item && 'type' in item ? item.type : undefined;
        const vocabId = item && 'vocabId' in item ? item.vocabId : undefined;
        if (typeof type !== 'string' || !SAVED_QUESTION_TYPES.includes(type) || typeof vocabId !== 'string') {
            return null;
        }
        kinds.push(type);
    }

    return kinds;
};

/**
 * True when a saved set of fill-in-the-blank questions can still be used for the setting. SOURCE_TO_TARGET needs every
 * question to ask the source word, TARGET_TO_SOURCE every question to ask a translation. MIXED needs both kinds, except
 * for a set of one question: one question cannot have two kinds, so it stays. A one-kind set of two or more is built again.
 */
export const savedFillInBlankFits = (questions: unknown, direction: FillInBlankDirection): boolean => {
    const kinds = savedQuestionKinds(questions);
    if (kinds === null) {
        return false;
    }

    if (direction === 'MIXED') {
        return kinds.length < 2 || new Set(kinds).size === SAVED_QUESTION_TYPES.length;
    }

    const expectedType = direction === 'SOURCE_TO_TARGET' ? 'textSource' : 'textTarget';

    return kinds.every((kind) => kind === expectedType);
};

/**
 * True when a submitted fill-in-the-blank set is kept as it is (Keep set): the learner submitted it, so it stays as saved on
 * every exam load, whatever the Classic setting says. Only a submitted set in the fill-in-the-blank shape is kept. A set of
 * another question type, or a broken set, is still made again. Other question types keep the stale rule (isExamStale).
 */
export const keepsSubmittedFillInBlank = (trainer: {
    questionType: QuestionType;
    questionAnswers?: unknown;
    lastExamSubmittedAt: Date | null;
    questionsGeneratedAt?: Date | null;
}): boolean => trainer.questionType === QuestionType.FILL_IN_THE_BLANK && isExamStale(trainer) && savedQuestionKinds(trainer.questionAnswers) !== null;
