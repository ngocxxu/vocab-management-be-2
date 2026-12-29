import { regradePassChange } from './pass-rules.util';

// An admin regrade (#67) moves the Pass count by one when the verdict flips, for a submit that counted as an attempt.
describe('regradePassChange', () => {
    test('a wrong submit that becomes right adds one Pass and flips the verdict', () => {
        expect(regradePassChange({ counts: true, previousPassed: false, passed: true, passes: 2, maxRepeat: 6 })).toEqual({
            verdictChanged: true,
            passes: 3,
            completes: false,
        });
    });

    test('a right submit that becomes wrong takes one Pass away', () => {
        expect(regradePassChange({ counts: true, previousPassed: true, passed: false, passes: 2, maxRepeat: 6 })).toEqual({
            verdictChanged: true,
            passes: 1,
            completes: false,
        });
    });

    test('the Pass count never goes below zero', () => {
        expect(regradePassChange({ counts: true, previousPassed: true, passed: false, passes: 0, maxRepeat: 6 })).toEqual({
            verdictChanged: true,
            passes: 0,
            completes: false,
        });
    });

    test('a submit that did not count changes the verdict but not the Pass count', () => {
        expect(regradePassChange({ counts: false, previousPassed: false, passed: true, passes: 2, maxRepeat: 6 })).toEqual({
            verdictChanged: true,
            passes: 2,
            completes: false,
        });
    });

    test('a regrade that keeps the verdict changes nothing', () => {
        expect(regradePassChange({ counts: true, previousPassed: true, passed: true, passes: 2, maxRepeat: 6 })).toEqual({
            verdictChanged: false,
            passes: 2,
            completes: false,
        });
    });

    test('a flip to right that reaches the max passes would complete the trainer', () => {
        expect(regradePassChange({ counts: true, previousPassed: false, passed: true, passes: 5, maxRepeat: 6 })).toEqual({
            verdictChanged: true,
            passes: 6,
            completes: true,
        });
    });

    test('a flip to wrong never completes the trainer', () => {
        expect(regradePassChange({ counts: true, previousPassed: true, passed: false, passes: 6, maxRepeat: 6 })).toEqual({
            verdictChanged: true,
            passes: 5,
            completes: false,
        });
    });
});
