import type { CancelResult } from './ai-job-dispatcher.service';
import type { ActiveVocabTrainerJob, TrainerQueueState } from '../dto/active-vocab-trainer-job.dto';
import type { AiCallOptions } from '../providers/ai-provider.interface';
import type { AiBatchRunOptions } from '../utils/ai-batch.util';
import type { AiCallTrace } from '@/domains/ai/utils/ai-job.util';
import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import type { AppLocale } from '@/shared/utils/locale.util';
import { Injectable } from '@nestjs/common';
import { ExamJobStatusDto } from '../../vocab-trainer/dto/exam-job-status.dto';
import { FillInBlankDirection, VocabWithTextTargets } from '../../vocab-trainer/utils';
import { AI_TASK } from '../constants/ai-task.constant';
import { AiGenerationException } from '../exceptions';
import { parseJsonOrThrow } from '../utils/ai-json.util';
import {
    EvaluateTranslationParams,
    QueueAudioEvaluationParams,
    QueueDialogueGenerationParams,
    QueueFillInBlankChoiceGenerationParams,
    QueueFillInBlankEvaluationParams,
    QueueJobResult,
    QueueMultipleChoiceGenerationParams,
    QueueRegradeParams,
    TranslateVocabParams,
} from '../utils/ai-service-types.util';
import { EvaluationResult, MultipleChoiceQuestion } from '../utils/type.util';
import { AiAudioService } from './ai-audio.service';
import { AiFillInBlankChoiceService } from './ai-fill-in-blank-choice.service';
import { AiFillInBlankGradingService } from './ai-fill-in-blank-grading.service';
import { AiLanguageNameService } from './ai-language-name.service';
import { AiMultipleChoiceService } from './ai-multiple-choice.service';
import { AiQueueService } from './ai-queue.service';
import { AiTaskRunner } from './ai-task-runner.service';
import { AiTranslationEvaluationService } from './ai-translation-evaluation.service';
import { AiTranslationService, TranslatedTextTargetResult } from './ai-translation.service';

@Injectable()
export class AiService {
    public constructor(
        private readonly aiTaskRunner: AiTaskRunner,
        private readonly translationService: AiTranslationService,
        private readonly multipleChoiceService: AiMultipleChoiceService,
        private readonly fillInBlankChoiceService: AiFillInBlankChoiceService,
        private readonly fillInBlankGradingService: AiFillInBlankGradingService,
        private readonly audioService: AiAudioService,
        private readonly translationEvaluationService: AiTranslationEvaluationService,
        private readonly queueService: AiQueueService,
        private readonly languageNameService: AiLanguageNameService,
        private readonly logger: LoggerService,
    ) {}

    /**
     * Translate vocab using AI when textTargets is empty
     */
    public async translateVocab(params: TranslateVocabParams): Promise<TranslatedTextTargetResult> {
        return this.translationService.translateVocab(params);
    }

    /**
     * Generate multiple choice questions for vocabulary training
     */
    public async generateMultipleChoiceQuestions(
        vocabList: VocabWithTextTargets[],
        userId?: string,
        runOptions: AiBatchRunOptions = {},
        direction: FillInBlankDirection = 'MIXED',
    ): Promise<MultipleChoiceQuestion[]> {
        return this.multipleChoiceService.generateMultipleChoiceQuestions(vocabList, userId, runOptions, direction);
    }

    /**
     * Generate fill-in-the-blank (cloze) multiple choice questions for vocabulary training
     */
    public async generateFillInBlankChoiceQuestions(
        vocabList: VocabWithTextTargets[],
        userId?: string,
        runOptions: AiBatchRunOptions = {},
        direction: FillInBlankDirection = 'MIXED',
    ): Promise<MultipleChoiceQuestion[]> {
        return this.fillInBlankChoiceService.generateFillInBlankChoiceQuestions(vocabList, userId, runOptions, direction);
    }

    /**
     * Evaluate all fill-in-blank answers in a single batch request
     */
    public async evaluateAllFillInBlankAnswers(
        evaluations: Array<{
            vocab: VocabWithTextTargets;
            userAnswer: string;
            systemAnswer: string;
            questionType: 'textSource' | 'textTarget';
        }>,
        userId?: string,
        locale?: AppLocale,
        trace?: AiCallTrace,
        batchOptions: AiBatchRunOptions = {},
    ): Promise<Array<{ isCorrect: boolean; explanation?: string }>> {
        return this.fillInBlankGradingService.evaluateAllFillInBlankAnswers(evaluations, userId, locale, trace, batchOptions);
    }

    public async getExamJobStatus(userId: string, vocabTrainerId: string, jobId: string): Promise<ExamJobStatusDto> {
        return this.queueService.getJobStatus(userId, vocabTrainerId, jobId);
    }

    public async queueAudioEvaluation(params: QueueAudioEvaluationParams): Promise<QueueJobResult> {
        return this.queueService.queueAudioEvaluation(params);
    }

    public async queueMultipleChoiceGeneration(params: QueueMultipleChoiceGenerationParams): Promise<QueueJobResult> {
        return this.queueService.queueMultipleChoiceGeneration(params);
    }

    public async queueDialogueGeneration(params: QueueDialogueGenerationParams): Promise<QueueJobResult> {
        return this.queueService.queueDialogueGeneration(params);
    }

    public async queueFillInBlankChoiceGeneration(params: QueueFillInBlankChoiceGenerationParams): Promise<QueueJobResult> {
        return this.queueService.queueFillInBlankChoiceGeneration(params);
    }

    public async queueFillInBlankEvaluation(params: QueueFillInBlankEvaluationParams): Promise<QueueJobResult> {
        return this.queueService.queueFillInBlankEvaluation(params);
    }

    public async queueRegrade(params: QueueRegradeParams): Promise<QueueJobResult> {
        return this.queueService.queueRegrade(params);
    }

    public async getActiveJobForTrainer(userId: string, vocabTrainerId: string): Promise<ActiveVocabTrainerJob | null> {
        return this.queueService.getActiveJobForTrainer(userId, vocabTrainerId);
    }

    public async cancelJob(userId: string, vocabTrainerId: string, jobId: string): Promise<CancelResult> {
        return this.queueService.cancelJob(userId, vocabTrainerId, jobId);
    }

    public async getQueueStatesForTrainers(userId: string, trainerIds: string[]): Promise<Map<string, TrainerQueueState>> {
        return this.queueService.getQueueStatesForTrainers(userId, trainerIds);
    }

    public async downloadAudioFromCloudinary(fileId: string, call: AiCallOptions = {}): Promise<Buffer> {
        return this.audioService.downloadAudioFromCloudinary(fileId, call);
    }

    public async transcribeAudio(audioBuffer: Buffer, mimeType: string, sourceLanguageCode: string, userId?: string, call: AiCallOptions = {}): Promise<string> {
        return this.audioService.transcribeAudio(audioBuffer, mimeType, sourceLanguageCode, userId, call);
    }

    public async evaluateTranslation(params: EvaluateTranslationParams, call: AiCallOptions = {}): Promise<EvaluationResult> {
        return this.translationEvaluationService.evaluateTranslation(params, call);
    }

    public formatMarkdownReport(evaluation: EvaluationResult, transcript: string): string {
        return this.translationEvaluationService.formatMarkdownReport(evaluation, transcript);
    }

    public async generateDialogueForVocabs(
        targetLanguageWords: string[],
        sourceLanguageWords: string[],
        targetLanguageCode: string,
        sourceLanguageCode: string,
        userId?: string,
    ): Promise<{ dialogue: Array<{ speaker: string; text: string }> }> {
        try {
            const targetLanguageName = await this.languageNameService.getLanguageName(targetLanguageCode);
            const sourceLanguageName = await this.languageNameService.getLanguageName(sourceLanguageCode);

            const wordsList = targetLanguageWords.join(', ');
            const sourceWordsList = sourceLanguageWords.join(', ');
            const prompt = `
You are a language learning assistant. Generate a natural dialogue between two speakers (A and B) 
in ${targetLanguageName} that incorporates ALL of the following vocabulary words naturally:

Vocabulary words (${targetLanguageName}): ${wordsList}

Important context:
- This dialogue will be translated by the user from ${targetLanguageName} to ${sourceLanguageName}
- When the user translates this dialogue, they MUST use the source words or their synonyms: ${sourceWordsList}
- The dialogue should be structured so that when translated, it naturally requires the use of these source words

Requirements:
1. Create a conversation between speakers A and B
2. Use ALL the provided vocabulary words naturally in context
3. The dialogue should be realistic and appropriate
4. The dialogue must have EXACTLY 4 lines total: 2 lines from speaker A and 2 lines from speaker B
5. Return the dialogue in JSON format

Format your response as JSON:
{
    "dialogue": [
        {"speaker": "A", "text": "..."},
        {"speaker": "B", "text": "..."},
        {"speaker": "A", "text": "..."},
        {"speaker": "B", "text": "..."}
    ]
}

Return ONLY the JSON object, no markdown formatting, no code blocks, no additional text.
                `;

            const text = await this.aiTaskRunner.run(AI_TASK.DIALOGUE_GENERATION, userId, {}, async ({ provider, options }) =>
                provider.generateContent(prompt, userId, { json: true, ...options }),
            );

            return parseJsonOrThrow<{
                dialogue: Array<{ speaker: string; text: string }>;
            }>(text);
        } catch (error: unknown) {
            this.logger.error(`Error generating dialogue: ${describeError(error)}`);
            const detail = error instanceof Error ? error.message : String(error);
            throw new AiGenerationException(detail);
        }
    }
}
