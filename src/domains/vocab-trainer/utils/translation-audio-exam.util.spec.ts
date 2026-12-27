import { buildTranslationAudioExam, collectSourceWords, findDialogueMarks } from './translation-audio-exam.util';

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
        const vocabs = [
            { textSource: 'avoid', textTargets: [{ textTarget: 'tránh mặt' }] },
            { textSource: 'obvious', textTargets: [{ textTarget: 'hiển nhiên' }] },
        ] as never[];
        const lines = [line('Muốn tránh mặt thì hiển nhiên rồi.')];

        // Act
        const exam = buildTranslationAudioExam(vocabs, lines);

        // Assert
        expect(exam.sourceWords).toEqual(['avoid', 'obvious']);
        expect(exam.dialogueMarks.map((m) => m.word)).toEqual(['tránh mặt', 'hiển nhiên']);
    });
});
