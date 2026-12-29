import { Module, forwardRef } from '@nestjs/common';
import { AiModule } from '../ai';
import { LanguageModule } from '../catalog/language';
import { NotificationModule } from '../notification';
import { ConfigModule } from '../platform/config/config.module';
import { ReminderModule } from '../reminder';
import { VocabModule } from '../vocab';
import { ClassicSettingsController, SrsSettingsController, VocabTrainerController } from './controllers';
import { VocabTrainerRepository } from './repositories';
import { ClassicSettingsService, FsrsDefaultsService, VocabTrainerAttemptService, VocabTrainerRegradeService, VocabTrainerReminderService, VocabTrainerService } from './services';

@Module({
    imports: [forwardRef(() => ReminderModule), forwardRef(() => AiModule), LanguageModule, NotificationModule, VocabModule, ConfigModule],
    controllers: [VocabTrainerController, SrsSettingsController, ClassicSettingsController],
    providers: [
        VocabTrainerRepository,
        VocabTrainerService,
        FsrsDefaultsService,
        ClassicSettingsService,
        VocabTrainerAttemptService,
        VocabTrainerReminderService,
        VocabTrainerRegradeService,
    ],
    exports: [VocabTrainerService, VocabTrainerRepository, VocabTrainerAttemptService],
})
export class VocabTrainerModule {}
