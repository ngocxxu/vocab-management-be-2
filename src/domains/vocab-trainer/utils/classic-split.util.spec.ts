import { TrainerMode } from '@prisma/client';
import { CLASSIC_MAX_VOCABS_PER_TRAINER, FSRS_MAX_VOCABS_PER_TRAINER, maxVocabsPerTrainer, splitVocabIdsIntoTrainers } from './classic-split.util';

const ids = (count: number): string[] => Array.from({ length: count }, (_, index) => `v${index}`);

describe('splitVocabIdsIntoTrainers', () => {
    it('keeps one trainer for a pick at the limit', () => {
        // Arrange
        const vocabIds = ids(CLASSIC_MAX_VOCABS_PER_TRAINER);

        // Act
        const groups = splitVocabIdsIntoTrainers(vocabIds, CLASSIC_MAX_VOCABS_PER_TRAINER);

        // Assert
        expect(groups).toEqual([vocabIds]);
    });

    it('splits 31 words into 16 and 15, not 30 and 1', () => {
        // Arrange
        const vocabIds = ids(31);

        // Act
        const sizes = splitVocabIdsIntoTrainers(vocabIds, CLASSIC_MAX_VOCABS_PER_TRAINER).map((group) => group.length);

        // Assert
        expect(sizes).toEqual([16, 15]);
    });

    it('balances 61 words into 21, 20 and 20', () => {
        // Arrange
        const vocabIds = ids(61);

        // Act
        const sizes = splitVocabIdsIntoTrainers(vocabIds, CLASSIC_MAX_VOCABS_PER_TRAINER).map((group) => group.length);

        // Assert
        expect(sizes).toEqual([21, 20, 20]);
    });

    it('keeps every id once and in order across the groups', () => {
        // Arrange
        const vocabIds = ids(77);

        // Act
        const flattened = splitVocabIdsIntoTrainers(vocabIds, CLASSIC_MAX_VOCABS_PER_TRAINER).flat();

        // Assert
        expect(flattened).toEqual(vocabIds);
    });

    it('gives no group for an empty pick', () => {
        // Arrange / Act
        const groups = splitVocabIdsIntoTrainers([], CLASSIC_MAX_VOCABS_PER_TRAINER);

        // Assert
        expect(groups).toEqual([]);
    });
});

describe('maxVocabsPerTrainer', () => {
    it('gives the Classic limit and the FSRS limit by mode', () => {
        // Arrange / Act / Assert
        expect(maxVocabsPerTrainer(TrainerMode.CLASSIC)).toBe(CLASSIC_MAX_VOCABS_PER_TRAINER);
        expect(maxVocabsPerTrainer(TrainerMode.FSRS)).toBe(FSRS_MAX_VOCABS_PER_TRAINER);
    });

    it('uses the Classic limit when the mode is not given', () => {
        // Arrange / Act / Assert
        expect(maxVocabsPerTrainer(undefined)).toBe(CLASSIC_MAX_VOCABS_PER_TRAINER);
    });
});
