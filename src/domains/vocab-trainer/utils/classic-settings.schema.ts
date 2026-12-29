import { z } from 'zod';

/** Config (scope USER) key of the Classic settings. Stored as one JSON object, read by ClassicSettingsService. */
export const CLASSIC_SETTINGS_CONFIG_KEY = 'classic.settings';

/**
 * How a Classic fill-in-the-blank question is asked. SOURCE_TO_TARGET: the source word is shown, its translation is typed.
 * TARGET_TO_SOURCE: a translation is shown, the source word is typed. MIXED: a random direction for each question.
 */
export const FILL_IN_BLANK_DIRECTIONS = ['SOURCE_TO_TARGET', 'TARGET_TO_SOURCE', 'MIXED'] as const;

export type FillInBlankDirection = (typeof FILL_IN_BLANK_DIRECTIONS)[number];

export const classicSettingsSchema = z.strictObject({
    fillInBlankDirection: z.enum(FILL_IN_BLANK_DIRECTIONS),
});

export type ClassicSettings = z.infer<typeof classicSettingsSchema>;

/** MIXED is how questions were always asked, so a user who never sets this sees no change. */
export const SYSTEM_CLASSIC_SETTINGS: ClassicSettings = { fillInBlankDirection: 'MIXED' };
