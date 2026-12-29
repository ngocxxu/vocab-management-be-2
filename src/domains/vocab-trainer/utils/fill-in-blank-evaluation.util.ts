import type { VocabWithTextTargets } from './type.util';

/** One answer of a fill-in-blank submit. `content` is the question text the client sent: display only, never graded (#17). */
export interface FillInBlankAnswer {
    userAnswer: string;
    systemAnswer: string;
    content?: string | null;
}

/** One graded answer of a fill-in-blank submit, as the evaluation job takes it. `questionText` is the question the server saved (#67). */
export interface FillInBlankEvaluationItem {
    answerSubmission: FillInBlankAnswer;
    vocab: VocabWithTextTargets;
    answerType: 'textSource' | 'textTarget';
    /** Absent on items built by hand (older callers): the grader then uses the wording it builds itself. */
    questionText?: string | null;
}

/** Trimmed question text. Null when the client sent none, or only spaces. */
export function toQuestionContent(content: string | null | undefined): string | null {
    const trimmed = content?.trim();
    return trimmed ? trimmed : null;
}

/** The answers as the snapshot and the job keep them: one entry per question, with `content` null when absent. */
export function toAnswerSubmissions(answers: FillInBlankAnswer[]): Array<{ userAnswer: string; systemAnswer: string; content: string | null }> {
    return answers.map((answer) => ({
        userAnswer: answer.userAnswer,
        systemAnswer: answer.systemAnswer,
        content: toQuestionContent(answer.content),
    }));
}

/** A typed fill-in-blank question as the server stored it at generation. Its `correctAnswer` is the answer key. */
export interface StoredFillInBlankQuestion {
    correctAnswer: string;
    type: 'textSource' | 'textTarget';
    content?: string;
    vocabId: string;
}

/**
 * Pairs each submitted answer with the stored question at the same position (#17). The stored question gives the answer key,
 * the answer type, the vocab and the question text (#67). The client's systemAnswer is never read. `unmatched` counts questions whose vocab is no longer assigned.
 */
export function pairFillInBlankAnswers(
    storedQuestions: StoredFillInBlankQuestion[],
    wordTestInputs: Array<{ userAnswer: string; content?: string | null }>,
    vocabs: VocabWithTextTargets[],
): { answerSubmissions: ReturnType<typeof toAnswerSubmissions>; items: FillInBlankEvaluationItem[]; unmatched: number } {
    const answers: FillInBlankAnswer[] = storedQuestions.map((question, index) => ({
        userAnswer: wordTestInputs[index].userAnswer,
        systemAnswer: question.correctAnswer,
        content: wordTestInputs[index].content,
    }));

    const items: FillInBlankEvaluationItem[] = [];
    let unmatched = 0;
    storedQuestions.forEach((question, index) => {
        const vocab = vocabs.find((candidate) => candidate.id === question.vocabId);
        if (!vocab) {
            unmatched += 1;
            return;
        }
        items.push({ answerSubmission: answers[index], vocab, answerType: question.type, questionText: question.content ?? null });
    });

    return { answerSubmissions: toAnswerSubmissions(answers), items, unmatched };
}

/** The evaluations of a fill-in-blank job, one per answer that matched a question. `content` only reaches the stored result. */
export function toFillInBlankEvaluations(items: FillInBlankEvaluationItem[]) {
    return items.map((item) => ({
        vocab: item.vocab,
        userAnswer: item.answerSubmission.userAnswer,
        systemAnswer: item.answerSubmission.systemAnswer,
        questionType: item.answerType,
        vocabId: item.vocab.id,
        content: toQuestionContent(item.answerSubmission.content),
        questionText: item.questionText,
    }));
}
