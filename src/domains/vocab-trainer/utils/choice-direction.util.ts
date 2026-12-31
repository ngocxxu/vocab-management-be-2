import type { FillInBlankDirection } from './classic-settings.schema';

/** The type stored on a Classic choice question. It names the language of the question's answer. */
export type ChoiceQuestionType = 'textSource' | 'textTarget';

/** Multiple choice: a question that asks the source word has its answer in the target language, so it is textTarget. */
export const multipleChoiceType = (asksSource: boolean): ChoiceQuestionType => (asksSource ? 'textTarget' : 'textSource');

/** Fill in the blank (choice): a question that asks the source word answers with the source word, so it is textSource. */
export const clozeType = (asksSource: boolean): ChoiceQuestionType => (asksSource ? 'textSource' : 'textTarget');

/**
 * Which questions of a new set ask the source word. SOURCE_TO_TARGET asks all of them, TARGET_TO_SOURCE none. MIXED gives each
 * half of them, in a random order, so a set of two or more always has both kinds.
 */
export const askSourceFlags = (count: number, direction: FillInBlankDirection, random: () => number = Math.random): boolean[] => {
    if (direction === 'SOURCE_TO_TARGET') {
        return Array.from({ length: count }, () => true);
    }

    if (direction === 'TARGET_TO_SOURCE') {
        return Array.from({ length: count }, () => false);
    }

    return Array.from({ length: count }, (_, index) => ({ asksSource: index % 2 === 0, key: random() }))
        .sort((a, b) => a.key - b.key)
        .map((item) => item.asksSource);
};

/**
 * True when a saved set of choice questions can still be used for the setting. SOURCE_TO_TARGET needs every question stored
 * with the source-asking type, TARGET_TO_SOURCE every question stored with the other type. MIXED always keeps the saved set:
 * a set made before this setting existed is mixed or not, and making it again for MIXED would call the AI for every such trainer.
 */
export const savedChoiceFits = (questions: unknown[], direction: FillInBlankDirection, typeOf: (asksSource: boolean) => ChoiceQuestionType): boolean => {
    if (direction === 'MIXED') {
        return true;
    }

    const expectedType = typeOf(direction === 'SOURCE_TO_TARGET');

    return questions.every((question) => typeof question === 'object' && question !== null && 'type' in question && question.type === expectedType);
};
