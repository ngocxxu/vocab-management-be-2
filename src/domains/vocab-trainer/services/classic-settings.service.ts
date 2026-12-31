import { ConfigService } from '@/domains/platform/config/services/config.service';
import { Injectable } from '@nestjs/common';
import {
    CLASSIC_SETTINGS_CONFIG_KEY,
    ClassicSettings,
    classicSettingsSchema,
    FillInBlankDirection,
    legacyClassicSettingsSchema,
    SYSTEM_CLASSIC_SETTINGS,
} from '../utils/classic-settings.schema';

/**
 * The Classic settings of a user, kept in Config (scope USER) the same way as the FSRS defaults. Read when a Classic exam
 * builds its fill-in-the-blank questions. A stored value that is not valid is ignored instead of breaking the app.
 */
@Injectable()
export class ClassicSettingsService {
    public constructor(private readonly configService: ConfigService) {}

    public async getSettings(userId: string): Promise<ClassicSettings> {
        const stored = await this.configService.getConfig(userId, CLASSIC_SETTINGS_CONFIG_KEY);
        const parsed = classicSettingsSchema.safeParse(stored);
        if (parsed.success) {
            return parsed.data;
        }

        const legacy = legacyClassicSettingsSchema.safeParse(stored);
        return legacy.success ? { direction: legacy.data.fillInBlankDirection } : { ...SYSTEM_CLASSIC_SETTINGS };
    }

    /** The controller validates the direction before it gets here. */
    public async updateSettings(userId: string, direction: FillInBlankDirection): Promise<ClassicSettings> {
        const settings: ClassicSettings = { direction };
        await this.configService.setUserConfig(userId, CLASSIC_SETTINGS_CONFIG_KEY, settings);

        return settings;
    }
}
