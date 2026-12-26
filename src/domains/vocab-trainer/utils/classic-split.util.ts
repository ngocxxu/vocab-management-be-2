import { TrainerMode } from '@prisma/client';

/** Most words one Classic trainer (one test) can hold. A bigger pick is split into several trainers on create. */
export const CLASSIC_MAX_VOCABS_PER_TRAINER = 30;

/** Most words one FSRS trainer can hold. Same rule as Classic. */
export const FSRS_MAX_VOCABS_PER_TRAINER = 30;

export const maxVocabsPerTrainer = (mode: TrainerMode | undefined): number => (mode === TrainerMode.FSRS ? FSRS_MAX_VOCABS_PER_TRAINER : CLASSIC_MAX_VOCABS_PER_TRAINER);

/**
 * Sizes of the trainers that `count` words become. The sizes are balanced: 31 words give 16 + 15, not 30 + 1.
 * Sizes differ by at most one word, and no size is over `maxPerTrainer`.
 */
export const balancedGroupSizes = (count: number, maxPerTrainer: number): number[] => {
    const groupCount = Math.ceil(count / maxPerTrainer);
    const sizes: number[] = [];
    let left = count;
    for (let remaining = groupCount; remaining > 0; remaining--) {
        const size = Math.ceil(left / remaining);
        sizes.push(size);
        left -= size;
    }

    return sizes;
};

/** Splits the vocab ids of one create into the groups that each become one trainer, with the sizes of `balancedGroupSizes`. */
export const splitVocabIdsIntoTrainers = (vocabIds: readonly string[], maxPerTrainer: number): string[][] => {
    const groups: string[][] = [];
    let start = 0;
    for (const size of balancedGroupSizes(vocabIds.length, maxPerTrainer)) {
        groups.push(vocabIds.slice(start, start + size));
        start += size;
    }

    return groups;
};
