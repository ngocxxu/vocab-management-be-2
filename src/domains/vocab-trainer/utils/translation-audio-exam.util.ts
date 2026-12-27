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
    /** Language of the answers (the learner's answer language). Null when the trainer has no vocabs. */
    sourceLanguageCode: string | null;
    /** Language of the dialogue (the language the learner translates from). Null when the trainer has no vocabs. */
    targetLanguageCode: string | null;
}

/** The parts of an assigned vocab that the exam needs. */
export type ExamVocab = {
    textSource: string;
    sourceLanguageCode: string;
    targetLanguageCode: string;
    textTargets?: Array<Pick<VocabWithTextTargets['textTargets'][number], 'textTarget'>>;
};

/** Scripts written without spaces between words. Whole-word matching cannot find where a phrase starts or ends, so they get no marks. */
const UNSPACED_LANGUAGES = new Set(['zh', 'ja', 'th']);

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A match must not sit inside a longer word: letters, combining marks and digits on either side block it. */
const boundedPattern = (phrase: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(phrase)}(?![\\p{L}\\p{M}\\p{N}])`, 'giu');

const overlaps = (taken: Array<[number, number]>, start: number, end: number): boolean => taken.some(([s, e]) => start < e && s < end);

/** A stored dialogue line is untrusted JSON from the AI job, so check its shape before use. */
const isDialogueLine = (line: unknown): line is { text: string } => typeof line === 'object' && line !== null && typeof (line as { text?: unknown }).text === 'string';

/**
 * Finds every target phrase in every dialogue line (case-insensitive, whole words).
 * Longer phrases are matched first, and a match never overlaps an earlier one.
 * Offsets come from the raw line text, so start..end always slices to `word`.
 * Text that is not in Unicode NFC form does not match, so it gets no marks rather than wrong offsets.
 * Lines without a string `text` are skipped; their turnIndex still counts the array position.
 */
export function findDialogueMarks(lines: unknown[], targetWords: string[]): DialogueMark[] {
    const phrases = [...new Set(targetWords.map((word) => word.normalize('NFC').trim()).filter((word) => word.length > 0))].sort((a, b) => b.length - a.length);

    const marks: DialogueMark[] = [];
    lines.forEach((line, turnIndex) => {
        if (!isDialogueLine(line)) {
            return;
        }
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
export function collectSourceWords(vocabs: Array<Pick<ExamVocab, 'textSource'>>): string[] {
    const words = vocabs.map((vocab) => vocab.textSource.trim()).filter((word) => word.length > 0);
    return [...new Set(words)];
}

/** True when the target language separates words with spaces, so whole-word marks are meaningful. */
export function supportsDialogueMarks(targetLanguageCode: string | null | undefined): boolean {
    const primary = (targetLanguageCode ?? '').toLowerCase().split('-')[0];
    return !UNSPACED_LANGUAGES.has(primary);
}

/**
 * Everything the translation-audio exam needs besides the dialogue itself.
 * The dialogue is generated with the first vocab's languages, so the languages reported here are the first vocab's too.
 */
export function buildTranslationAudioExam(vocabs: ExamVocab[], lines: unknown[]): TranslationAudioExamPayload {
    const targetWords = vocabs.flatMap((vocab) => (vocab.textTargets ?? []).map((target) => target.textTarget));
    const targetLanguageCode = vocabs[0]?.targetLanguageCode ?? null;
    return {
        sourceWords: collectSourceWords(vocabs),
        dialogueMarks: supportsDialogueMarks(targetLanguageCode) ? findDialogueMarks(lines, targetWords) : [],
        sourceLanguageCode: vocabs[0]?.sourceLanguageCode ?? null,
        targetLanguageCode,
    };
}
