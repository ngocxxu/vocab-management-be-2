/**
 * The saved questions are stale when the trainer was submitted after they were made. A stale set is made again on the next exam
 * GET, and the list must not show Start exam for it. A set made after the last submit is fresh. A fill-in-the-blank set is the
 * exception: a submitted one is kept as saved (keepsSubmittedFillInBlank in fill-in-blank-direction.util.ts).
 *
 * Only `lastExamSubmittedAt` and `questionsGeneratedAt` are read. `lastExamSubmittedAt` is not changed here, because the grading
 * processors use it to stop an attempt from counting twice (see isAttemptApplied in pass-rules.util.ts).
 */
export function isExamStale(trainer: { lastExamSubmittedAt: Date | null; questionsGeneratedAt?: Date | null }): boolean {
    if (trainer.lastExamSubmittedAt === null) {
        return false;
    }

    // Rows made before this column existed have no time: treat them as made before the submit.
    if (!trainer.questionsGeneratedAt) {
        return true;
    }

    return trainer.lastExamSubmittedAt > trainer.questionsGeneratedAt;
}
