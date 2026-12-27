import { buildTranslationAudioExam, collectSourceWords, ExamVocab, findDialogueMarks, supportsDialogueMarks } from './translation-audio-exam.util';

const line = (text: string) => ({ text });

describe('findDialogueMarks', () => {
    test('returns offsets that slice back to the matched word', () => {
        // Arrange
        const lines = [line('Bạn có thấy anh Minh cứ im lặng không?')];

        // Act
        const marks = findDialogueMarks(lines, ['im lặng']);

        // Assert
        expect(marks).toHaveLength(1);
        expect(lines[0].text.slice(marks[0].start, marks[0].end)).toBe('im lặng');
        expect(marks[0]).toMatchObject({ turnIndex: 0, word: 'im lặng' });
    });

    test('matches case-insensitively', () => {
        // Arrange + Act
        const marks = findDialogueMarks([line('Hỏi Thẳng nhé')], ['hỏi thẳng']);

        // Assert
        expect(marks).toEqual([{ turnIndex: 0, start: 0, end: 9, word: 'Hỏi Thẳng' }]);
    });

    test('prefers the longer phrase and does not overlap matches', () => {
        // Arrange: "thẳng" is inside "hỏi thẳng"
        const lines = [line('Có lẽ hỏi thẳng để rõ chuyện.')];

        // Act
        const marks = findDialogueMarks(lines, ['thẳng', 'hỏi thẳng']);

        // Assert
        expect(marks.map((m) => m.word)).toEqual(['hỏi thẳng']);
    });

    test('does not match inside a longer word', () => {
        // Arrange: "ấy" must not match inside "đấy"
        const lines = [line('Chuyện đấy là thật.')];

        // Act + Assert
        expect(findDialogueMarks(lines, ['ấy'])).toEqual([]);
    });

    test('does not match a digit inside a longer number', () => {
        // Arrange + Act + Assert: "2" is not part of "2026"
        expect(findDialogueMarks([line('Năm 2026 rồi.')], ['2'])).toEqual([]);
    });

    test('does not match a numeric phrase inside a longer number', () => {
        // Arrange + Act + Assert: "2 giờ" must not match inside "12 giờ"
        expect(findDialogueMarks([line('Lúc 12 giờ rồi.')], ['2 giờ'])).toEqual([]);
    });

    test('matches a numeric phrase as a whole', () => {
        // Arrange + Act
        const marks = findDialogueMarks([line('Lúc 2 giờ nhé.')], ['2 giờ']);

        // Assert
        expect(marks).toEqual([{ turnIndex: 0, start: 4, end: 9, word: '2 giờ' }]);
    });

    test('skips lines without a string text but keeps the array position as turnIndex', () => {
        // Arrange: a stored dialogue can be malformed JSON
        const lines: unknown[] = [{ speaker: 'A' }, null, { text: 42 }, line('Tránh mặt nhé')];

        // Act
        const marks = findDialogueMarks(lines, ['tránh mặt']);

        // Assert
        expect(marks).toEqual([{ turnIndex: 3, start: 0, end: 9, word: 'Tránh mặt' }]);
    });

    test('reports the line index as turnIndex across lines', () => {
        // Arrange
        const lines = [line('Anh nhắn tin đi.'), line('Tôi nhắn tin rồi, nhắn tin nữa.')];

        // Act
        const marks = findDialogueMarks(lines, ['nhắn tin']);

        // Assert
        expect(marks.map((m) => m.turnIndex)).toEqual([0, 1, 1]);
        expect(marks.every((m) => lines[m.turnIndex].text.slice(m.start, m.end) === m.word)).toBe(true);
    });

    test('escapes regex characters in target phrases', () => {
        // Arrange + Act
        const marks = findDialogueMarks([line('Giá là 5.0 (đô).')], ['5.0 (đô)']);

        // Assert
        expect(marks).toHaveLength(1);
        expect(marks[0].word).toBe('5.0 (đô)');
    });

    test('returns no marks when there are no target words or no lines', () => {
        expect(findDialogueMarks([line('Xin chào')], [])).toEqual([]);
        expect(findDialogueMarks([], ['xin chào'])).toEqual([]);
    });
});

describe('supportsDialogueMarks', () => {
    test.each(['zh', 'zh-TW', 'ja', 'th'])('is false for the unspaced language %s', (code) => {
        expect(supportsDialogueMarks(code)).toBe(false);
    });

    test.each(['vi', 'en', 'ko'])('is true for the spaced language %s', (code) => {
        expect(supportsDialogueMarks(code)).toBe(true);
    });
});

describe('collectSourceWords', () => {
    test('returns unique English words in assignment order', () => {
        // Arrange
        const vocabs = [{ textSource: 'avoid' }, { textSource: 'obvious' }, { textSource: 'avoid' }];

        // Act + Assert
        expect(collectSourceWords(vocabs)).toEqual(['avoid', 'obvious']);
    });
});

describe('buildTranslationAudioExam', () => {
    test('combines source words with marks for every target phrase of every assigned vocab', () => {
        // Arrange
        const vocabs: ExamVocab[] = [
            { textSource: 'avoid', sourceLanguageCode: 'en', targetLanguageCode: 'vi', textTargets: [{ textTarget: 'tránh mặt' }] },
            { textSource: 'obvious', sourceLanguageCode: 'en', targetLanguageCode: 'vi', textTargets: [{ textTarget: 'hiển nhiên' }] },
        ];
        const lines = [line('Muốn tránh mặt thì hiển nhiên rồi.')];

        // Act
        const exam = buildTranslationAudioExam(vocabs, lines);

        // Assert
        expect(exam.sourceWords).toEqual(['avoid', 'obvious']);
        expect(exam.sourceLanguageCode).toBe('en');
        expect(exam.targetLanguageCode).toBe('vi');
        expect(exam.dialogueMarks.map((m) => m.word)).toEqual(['tránh mặt', 'hiển nhiên']);
    });

    test('returns no marks for an unspaced target language but keeps the source words', () => {
        // Arrange
        const vocabs: ExamVocab[] = [{ textSource: 'hello', sourceLanguageCode: 'en', targetLanguageCode: 'zh', textTargets: [{ textTarget: '你好' }] }];

        // Act
        const exam = buildTranslationAudioExam(vocabs, [line('你好，朋友。')]);

        // Assert
        expect(exam).toEqual({ sourceWords: ['hello'], dialogueMarks: [], sourceLanguageCode: 'en', targetLanguageCode: 'zh' });
    });

    test('does not fail when a vocab has no target phrases', () => {
        // Arrange
        const vocabs: ExamVocab[] = [{ textSource: 'avoid', sourceLanguageCode: 'en', targetLanguageCode: 'vi' }];

        // Act
        const exam = buildTranslationAudioExam(vocabs, [line('Xin chào')]);

        // Assert
        expect(exam).toEqual({ sourceWords: ['avoid'], dialogueMarks: [], sourceLanguageCode: 'en', targetLanguageCode: 'vi' });
    });

    test('reports no languages when the trainer has no vocabs', () => {
        // Arrange + Act
        const exam = buildTranslationAudioExam([], [line('Xin chào')]);

        // Assert
        expect(exam).toEqual({ sourceWords: [], dialogueMarks: [], sourceLanguageCode: null, targetLanguageCode: null });
    });
});
