import { Module, forwardRef } from '@nestjs/common';
import { LanguageModule } from '../catalog/language';
import { WordTypeModule } from '../catalog/word-type';
import { UserModule } from '../identity/user';
import { NotificationModule } from '../notification';
import { ConfigModule } from '../platform/config';
import { EventsModule } from '../platform/events';
import { ReminderModule } from '../reminder';
import { VocabModule } from '../vocab';
import { VocabTrainerModule } from '../vocab-trainer';
import { AiCallModule } from './ai-call.module';
import { EMBEDDING_MODELS } from './constants';
import { AiModelCatalogController } from './controllers';
import { AudioEvaluationProcessor } from './processors/audio-evaluation.processor';
import { DialogueGenerationProcessor } from './processors/dialogue-generation.processor';
import { FillInBlankChoiceGenerationProcessor } from './processors/fill-in-blank-choice-generation.processor';
import { FillInBlankEvaluationProcessor } from './processors/fill-in-blank-evaluation.processor';
import { MultipleChoiceGenerationProcessor } from './processors/multiple-choice-generation.processor';
import { CloudflareProvider } from './providers/cloudflare.provider';
import { EmbeddingProvider } from './providers/embedding.provider';
import { GeminiProvider } from './providers/gemini.provider';
import { GroqProvider } from './providers/groq.provider';
import { OmniRouteProvider } from './providers/omniroute.provider';
import { OpenRouterProvider } from './providers/openrouter.provider';
import { AiModelCatalogRepository } from './repositories';
import { AiAudioService } from './services/ai-audio.service';
import { AiFillInBlankChoiceService } from './services/ai-fill-in-blank-choice.service';
import { AiFillInBlankGradingService } from './services/ai-fill-in-blank-grading.service';
import { AiJobDispatcherService } from './services/ai-job-dispatcher.service';
import { AiJobDispatcherTick } from './services/ai-job-dispatcher.tick';
import { AiLanguageNameService } from './services/ai-language-name.service';
import { AiModelCatalogService } from './services/ai-model-catalog.service';
import { AiMultipleChoiceService } from './services/ai-multiple-choice.service';
import { AiQueueService } from './services/ai-queue.service';
import { AiTranslationEvaluationService } from './services/ai-translation-evaluation.service';
import { AiTranslationService } from './services/ai-translation.service';
import { AiService } from './services/ai.service';
import { EMBEDDING_MODEL_REGISTRY, EmbeddingModelStateService } from './services/embedding-model-state.service';
import { GradingNotificationService } from './services/grading-notification.service';
import { VocabTrainerJobLockService } from './services/vocab-trainer-job-lock.service';

@Module({
    imports: [
        AiCallModule,
        ConfigModule,
        EventsModule,
        LanguageModule,
        NotificationModule,
        ReminderModule,
        UserModule,
        WordTypeModule,
        forwardRef(() => VocabModule),
        forwardRef(() => VocabTrainerModule),
    ],
    controllers: [AiModelCatalogController],
    providers: [
        AiModelCatalogRepository,
        AiModelCatalogService,
        GeminiProvider,
        OpenRouterProvider,
        GroqProvider,
        OmniRouteProvider,
        CloudflareProvider,
        EmbeddingProvider,
        { provide: EMBEDDING_MODEL_REGISTRY, useValue: EMBEDDING_MODELS },
        EmbeddingModelStateService,
        AiLanguageNameService,
        AiTranslationService,
        AiFillInBlankGradingService,
        AiMultipleChoiceService,
        AiFillInBlankChoiceService,
        AiAudioService,
        AiTranslationEvaluationService,
        VocabTrainerJobLockService,
        GradingNotificationService,
        AiJobDispatcherService,
        AiJobDispatcherTick,
        AiQueueService,
        AiService,
        AudioEvaluationProcessor,
        MultipleChoiceGenerationProcessor,
        DialogueGenerationProcessor,
        FillInBlankChoiceGenerationProcessor,
        FillInBlankEvaluationProcessor,
    ],
    exports: [AiService, AiCallModule, EmbeddingProvider, EmbeddingModelStateService],
})
export class AiModule {}
