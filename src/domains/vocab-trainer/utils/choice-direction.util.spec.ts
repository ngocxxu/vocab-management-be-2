import { askSourceFlags, clozeType, multipleChoiceType, savedChoiceFits } from './choice-direction.util';

describe('askSourceFlags', () => {
    test('SOURCE_TO_TARGET: every question asks the source word', () => {
        // Act
        const flags = askSourceFlags(3, 'SOURCE_TO_TARGET');

        // Assert
        expect(flags).toEqual([true, true, true]);
    });

    test('TARGET_TO_SOURCE: no question asks the source word', () => {
        // Act
        const flags = askSourceFlags(3, 'TARGET_TO_SOURCE');

        // Assert
        expect(flags).toEqual([false, false, false]);
    });

    test('MIXED: exactly half of the questions ask the source word, whatever the random draw', () => {
        // Act
        const lowDraw = askSourceFlags(4, 'MIXED', () => 0.01);
        const highDraw = askSourceFlags(4, 'MIXED', () => 0.99);

        // Assert
        expect(lowDraw.filter(Boolean)).toHaveLength(2);
        expect(highDraw.filter(Boolean)).toHaveLength(2);
    });

    test('MIXED: a set of two or more always has both kinds', () => {
        // Act
        const flags = askSourceFlags(2, 'MIXED', () => 0.5);

        // Assert
        expect(new Set(flags).size).toBe(2);
    });
});

describe('multipleChoiceType and clozeType', () => {
    test('a multiple-choice question that asks the source word is stored as textTarget, the other as textSource', () => {
        // Assert
        expect(multipleChoiceType(true)).toBe('textTarget');
        expect(multipleChoiceType(false)).toBe('textSource');
    });

    test('a fill-in-the-blank choice question that asks the source word is stored as textSource, the other as textTarget', () => {
        // Assert
        expect(clozeType(true)).toBe('textSource');
        expect(clozeType(false)).toBe('textTarget');
    });
});

describe('savedChoiceFits', () => {
    test('MIXED keeps any saved set, so a set made before the setting is not made again', () => {
        // Act
        const fits = savedChoiceFits([{ type: 'textSource' }, { type: 'textSource' }], 'MIXED', clozeType);

        // Assert
        expect(fits).toBe(true);
    });

    test('SOURCE_TO_TARGET fits when every question has the source-asking type', () => {
        // Act
        const fits = savedChoiceFits([{ type: 'textTarget' }, { type: 'textTarget' }], 'SOURCE_TO_TARGET', multipleChoiceType);

        // Assert
        expect(fits).toBe(true);
    });

    test('SOURCE_TO_TARGET does not fit a set with one question of the other type', () => {
        // Act
        const fits = savedChoiceFits([{ type: 'textTarget' }, { type: 'textSource' }], 'SOURCE_TO_TARGET', multipleChoiceType);

        // Assert
        expect(fits).toBe(false);
    });

    test('TARGET_TO_SOURCE does not fit a set with no stored type', () => {
        // Act
        const fits = savedChoiceFits([{ content: 'question' }], 'TARGET_TO_SOURCE', clozeType);

        // Assert
        expect(fits).toBe(false);
    });
});
