import { Prisma, TrainerStatus } from '@prisma/client';
import { EvaluateResult, VocabWithTextTargets } from './type.util';

export function getRandomElements<T extends { id: string }>(arr: T[], n: number, exclude: T): T[] {
    const filtered = arr.filter((item) => item.id !== exclude.id);
    const shuffled = [...filtered].sort(() => 0.5 - Math.random());
    return shuffled.slice(0, n);
}

const getRandomTextTarget = (vocab: VocabWithTextTargets): string => {
    if (!vocab.textTargets?.length) return '';
    const randomIndex = Math.floor(Math.random() * vocab.textTargets.length);
    return vocab.textTargets[randomIndex]?.textTarget ?? '';
};

export const createQuestion = (vocab: VocabWithTextTargets, type: string, wrongVocabs: VocabWithTextTargets[]) => {
    const isSourceType = type === 'source';

    const content = [isSourceType ? vocab.textSource : getRandomTextTarget(vocab)];

    const systemSelected = {
        label: isSourceType ? getRandomTextTarget(vocab) : vocab.textSource,
        value: vocab.id,
    };

    const wrongOptions = wrongVocabs.map((item: VocabWithTextTargets) => ({
        label: isSourceType ? getRandomTextTarget(item) : (item.textSource ?? ''),
        value: item.id,
    }));

    const options = [systemSelected, ...wrongOptions].sort(() => 0.5 - Math.random());

    return { systemSelected, options, content, type };
};

/** One question of a choice exam: the answer the server stored for it, and the option the user picked. */
export interface ChoiceAnswerCheck {
    correctAnswer: string;
    userSelected: string;
}

/**
 * Scores a choice exam against the server's own answer key. A pick is right only when it equals this question's correct answer.
 * The client never supplies the key, so it cannot make a wrong pick count.
 */
export function evaluateMultipleChoiceAnswers(trainerId: string, checks: ChoiceAnswerCheck[], vocabIdMap?: Map<string, string>): EvaluateResult {
    const createResults: Prisma.VocabTrainerResultCreateManyInput[] = [];
    let correctAnswers = 0;

    for (const check of checks) {
        const isCorrect = check.userSelected.trim() === check.correctAnswer.trim();

        if (isCorrect) correctAnswers++;

        const vocabId = vocabIdMap?.get(check.correctAnswer) || null;

        // Prepare data for batch insert
        createResults.push({
            vocabTrainerId: trainerId,
            vocabId,
            status: isCorrect ? TrainerStatus.PASSED : TrainerStatus.FAILED,
            userSelected: check.userSelected,
            systemSelected: check.correctAnswer,
        } as Prisma.VocabTrainerResultCreateManyInput);
    }

    return { createResults, correctAnswers };
}

export function shuffleArray<T>(array: T[]): T[] {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}
