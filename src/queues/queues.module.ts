import { EReminderType } from '@/domains/reminder/utils';
import { BullAdapter } from '@bull-board/api/bullAdapter';
import { BullBoardModule } from '@bull-board/nestjs';
import { BullModule } from '@nestjs/bull';
import { Global, Module } from '@nestjs/common';
import { DEAD_LETTER_QUEUE_DEFAULT_OPTIONS, QUEUE_CONFIG } from './config/queue.config';
import { DEAD_LETTER_QUEUE, WORKLOAD_QUEUE_NAMES } from './constants/queue.constants';
import { JobFailureService } from './dlq/job-failure.service';
import { QueueFailureListener } from './dlq/queue-failure.listener';
import { AiChatProducer } from './producers/ai-chat.producer';
import { AudioEvaluationProducer } from './producers/audio-evaluation.producer';
import { DialogueGenerationProducer } from './producers/dialogue-generation.producer';
import { EmailReminderProducer } from './producers/email-reminder.producer';
import { FillInBlankChoiceGenerationProducer } from './producers/fill-in-blank-choice-generation.producer';
import { FillInBlankEvaluationProducer } from './producers/fill-in-blank-evaluation.producer';
import { MultipleChoiceGenerationProducer } from './producers/multiple-choice-generation.producer';
import { NotificationFcmProducer } from './producers/notification-fcm.producer';
import { NotificationProducer } from './producers/notification.producer';
import { SubjectGenerateProducer } from './producers/subject-generate.producer';
import { VocabGenerateTextTargetProducer } from './producers/vocab-generate-text-target.producer';
import { VocabTranslationProducer } from './producers/vocab-translation.producer';

const workloadBullModules = WORKLOAD_QUEUE_NAMES.map((name) =>
    BullModule.registerQueue({
        name,
        defaultJobOptions: QUEUE_CONFIG[name as EReminderType].defaultJobOptions,
    }),
);

const workloadBoardModules = WORKLOAD_QUEUE_NAMES.map((name) =>
    BullBoardModule.forFeature({
        name,
        adapter: BullAdapter,
    }),
);

const deadLetterBull = BullModule.registerQueue({
    name: DEAD_LETTER_QUEUE,
    defaultJobOptions: DEAD_LETTER_QUEUE_DEFAULT_OPTIONS,
});

const deadLetterBoard = BullBoardModule.forFeature({
    name: DEAD_LETTER_QUEUE,
    adapter: BullAdapter,
});

const producers = [
    AiChatProducer,
    AudioEvaluationProducer,
    MultipleChoiceGenerationProducer,
    FillInBlankChoiceGenerationProducer,
    FillInBlankEvaluationProducer,
    DialogueGenerationProducer,
    VocabTranslationProducer,
    EmailReminderProducer,
    NotificationProducer,
    NotificationFcmProducer,
    SubjectGenerateProducer,
    VocabGenerateTextTargetProducer,
];

@Global()
@Module({
    imports: [...workloadBullModules, deadLetterBull, ...workloadBoardModules, deadLetterBoard],
    providers: [...producers, JobFailureService, QueueFailureListener],
    exports: [BullModule, ...producers],
})
export class QueuesModule {}
