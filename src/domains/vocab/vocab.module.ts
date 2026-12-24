import { BullModule } from '@nestjs/bull';
import { Module, forwardRef } from '@nestjs/common';
import { AiModule } from '../ai';
import { LanguageFolderModule } from '../catalog/language-folder';
import { PlanModule } from '../catalog/plan';
import { SubjectModule } from '../catalog/subject';
import { ApiKeyModule } from '../identity/api-key';
import { NotificationModule } from '../notification/notification.module';
import { ConfigModule } from '../platform/config/config.module';
import { EventsModule } from '../platform/events/events.module';
import { EReminderType } from '../reminder/utils';
import { EmbeddingModelController, TextTargetController, VocabController } from './controllers';
import { CdcWebhookController } from './controllers/cdc-webhook.controller';
import { VocabGenerateTextTargetProcessor } from './processors/vocab-generate-text-target.processor';
import { VocabTranslationProcessor } from './processors/vocab-translation.processor';
import { FsrsRepository, VocabEmbeddingRepository, VocabMasteryRepository, VocabRelatedWordRepository, VocabRepository } from './repositories';
import {
    EmbeddingModelAdminService,
    FsrsReviewService,
    FsrsService,
    FsrsSessionService,
    FsrsStatsService,
    VocabMasteryService,
    VocabRelatedWordService,
    VocabService,
} from './services';
import { QdrantService } from './services/qdrant.service';
import { VocabEmbeddingWorkerService } from './services/vocab-embedding-worker.service';
import { VocabTextTargetService } from './services/vocab-text-target.service';

@Module({
    imports: [
        PlanModule,
        forwardRef(() => SubjectModule),
        forwardRef(() => AiModule),
        forwardRef(() => LanguageFolderModule),
        ApiKeyModule,
        NotificationModule,
        EventsModule,
        ConfigModule,
        BullModule.registerQueue({ name: EReminderType.VOCAB_GENERATE_TEXT_TARGET }),
    ],
    controllers: [VocabController, TextTargetController, CdcWebhookController, EmbeddingModelController],
    providers: [
        VocabRepository,
        VocabMasteryRepository,
        VocabRelatedWordRepository,
        VocabEmbeddingRepository,
        VocabService,
        VocabMasteryService,
        FsrsRepository,
        FsrsService,
        FsrsReviewService,
        FsrsSessionService,
        FsrsStatsService,
        VocabRelatedWordService,
        VocabTextTargetService,
        VocabTranslationProcessor,
        VocabGenerateTextTargetProcessor,
        QdrantService,
        VocabEmbeddingWorkerService,
        EmbeddingModelAdminService,
    ],
    exports: [
        VocabService,
        VocabMasteryService,
        FsrsService,
        FsrsReviewService,
        FsrsSessionService,
        FsrsStatsService,
        FsrsRepository,
        VocabRelatedWordService,
        VocabRepository,
        VocabRelatedWordRepository,
    ],
})
export class VocabModule {}
