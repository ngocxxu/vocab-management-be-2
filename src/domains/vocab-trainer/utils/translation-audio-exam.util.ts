import type { VocabWithTextTargets } from './type.util';

/** One target-language phrase found in one dialogue line. start and end are UTF-16 offsets in that line's text. */
export interface DialogueMark {
    turnIndex: number;
    start: number;
    end: number;
    word: string;
}

export interface TranslationAudioExamPayload {
    sourceWords: string[];
    dialogueMarks: DialogueMark[];
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A match must not sit inside a longer word: letters and combining marks on either side block it. */
const boundedPattern = (phrase: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}])${escapeRegExp(phrase)}(?![\\p{L}\\p{M}])`, 'giu');

const overlaps = (taken: Array<[number, number]>, start: number, end: number): boolean => taken.some(([s, e]) => start < e && s < end);

/**
 * Finds every target phrase in every dialogue line (case-insensitive, whole words).
 * Longer phrases are matched first, and a match never overlaps an earlier one.
 * Offsets come from the raw line text, so start..end always slices to `word`.
 * Text that is not in Unicode NFC form does not match, so it gets no marks rather than wrong offsets.
 */
export function findDialogueMarks(lines: Array<{ text: string }>, targetWords: string[]): DialogueMark[] {
    const phrases = [...new Set(targetWords.map((word) => word.normalize('NFC').trim()).filter((word) => word.length > 0))].sort((a, b) => b.length - a.length);

    const marks: DialogueMark[] = [];
    lines.forEach((line, turnIndex) => {
        const taken: Array<[number, number]> = [];
        for (const phrase of phrases) {
            for (const match of line.text.matchAll(boundedPattern(phrase))) {
                const start = match.index ?? 0;
                const end = start + match[0].length;
                if (overlaps(taken, start, end)) {
                    continue;
                }
                taken.push([start, end]);
                marks.push({ turnIndex, start, end, word: match[0] });
            }
        }
    });

    return marks.sort((a, b) => a.turnIndex - b.turnIndex || a.start - b.start);
}

/** Source (English) words of the trainer, unique, in the order of the assignments. */
export function collectSourceWords(vocabs: Array<Pick<VocabWithTextTargets, 'textSource'>>): string[] {
    const words = vocabs.map((vocab) => vocab.textSource.trim()).filter((word) => word.length > 0);
    return [...new Set(words)];
}

/** Everything the translation-audio exam needs besides the dialogue itself. */
export function buildTranslationAudioExam(vocabs: VocabWithTextTargets[], lines: Array<{ text: string }>): TranslationAudioExamPayload {
    const targetWords = vocabs.flatMap((vocab) => (vocab.textTargets ?? []).map((target) => target.textTarget));
    return {
        sourceWords: collectSourceWords(vocabs),
        dialogueMarks: findDialogueMarks(lines, targetWords),
    };
}
