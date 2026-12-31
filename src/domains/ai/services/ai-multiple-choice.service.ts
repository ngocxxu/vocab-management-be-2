import type { AiCallOptions } from '../providers/ai-provider.interface';
import { LoggerService, RedisService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { askSourceFlags, FillInBlankDirection, multipleChoiceType, VocabWithTextTargets } from '../../vocab-trainer/utils';
import { AI_TASK } from '../constants/ai-task.constant';
import { AiGenerationException } from '../exceptions';
import { AiBatchRunOptions, clearGenerationBatchCache, runAiBatches } from '../utils/ai-batch.util';
import { findItemArray, unwrapItems } from '../utils/ai-items.util';
import { parseJsonOrThrow } from '../utils/ai-json.util';
import { TextTargetRecord, VocabForTextTargets } from '../utils/ai-text-types.util';
import { buildChoiceQuestions, isAiChoiceItem } from '../utils/choice-question.util';
import { AI_CONFIG } from '../utils/const.util';
import { MultipleChoiceQuestion } from '../utils/type.util';
import { AiLanguageNameService } from './ai-language-name.service';
import { AiTaskRunner } from './ai-task-runner.service';

type PreparedVocabItem = {
    index: number;
    vocab: VocabForTextTargets;
    questionType: 'source' | 'target';
    selectedTarget: string;
    sourceLanguageName: string;
    targetLanguageName: string;
    correctAnswer: string;
    content: string;
};

@Injectable()
export class AiMultipleChoiceService {
    private static readonly GENERATION_BATCH_SIZE = 3;
    private static readonly RAW_REPLY_LOG_LENGTH = 500;

    public constructor(
        private readonly aiTaskRunner: AiTaskRunner,
        private readonly languageNameService: AiLanguageNameService,
        private readonly logger: LoggerService,
        private readonly redis: RedisService,
    ) {}

    /** `direction` is the user's Classic setting. MIXED is the setting's own default. */
    public async generateMultipleChoiceQuestions(
        vocabList: VocabWithTextTargets[],
        userId?: string,
        runOptions: AiBatchRunOptions = {},
        direction: FillInBlankDirection = 'MIXED',
    ): Promise<MultipleChoiceQuestion[]> {
        if (vocabList.length === 0) return [];

        const preparedItems = await this.prepareVocabItems(vocabList, direction);
        if (preparedItems.length === 0) {
            return [];
        }

        const batches: PreparedVocabItem[][] = [];
        for (let index = 0; index < preparedItems.length; index += AiMultipleChoiceService.GENERATION_BATCH_SIZE) {
            batches.push(preparedItems.slice(index, index + AiMultipleChoiceService.GENERATION_BATCH_SIZE));
        }

        const scope = 'multiple-choice';
        const batchResults = await runAiBatches<MultipleChoiceQuestion[]>({
            scope,
            batchCount: batches.length,
            options: runOptions,
            logger: this.logger,
            redis: this.redis,
            invoke: async (batchNumber, call) => this.generateBatchQuestions(batches[batchNumber], userId, call),
        });
        const questions = batchResults.flat();

        // An empty exam must fail the job, not be saved as a finished exam with no questions
        if (questions.length === 0) {
            throw new AiGenerationException('AI returned no usable multiple-choice questions');
        }

        // The run finished, so the next run for this trainer must build new questions, not reuse these batches
        await clearGenerationBatchCache(this.redis, runOptions.jobKey, scope);

        return questions;
    }

    private async prepareVocabItems(vocabList: VocabWithTextTargets[], direction: FillInBlankDirection): Promise<PreparedVocabItem[]> {
        const vocabItems: Array<Omit<PreparedVocabItem, 'sourceLanguageName' | 'targetLanguageName' | 'correctAnswer' | 'content'>> = [];
        const eligible = vocabList.flatMap((vocabAny, index) => {
            const vocab = vocabAny as unknown as VocabForTextTargets;
            return vocab.textTargets && vocab.textTargets.length > 0 ? [{ index, vocab }] : [];
        });
        const asksSource = askSourceFlags(eligible.length, direction);

        eligible.forEach(({ index, vocab }, position) => {
            const textTargets = vocab.textTargets ?? [];
            const selectedTarget = textTargets[Math.floor(Math.random() * textTargets.length)];

            vocabItems.push({
                index,
                vocab,
                questionType: asksSource[position] ? 'source' : 'target',
                selectedTarget: selectedTarget?.textTarget ?? '',
            });
        });

        if (vocabItems.length === 0) return [];

        return Promise.all(
            vocabItems.map(async (item) => {
                const sourceLanguageName = await this.languageNameService.getLanguageName(item.vocab.sourceLanguageCode);
                const targetLanguageName = await this.languageNameService.getLanguageName(item.vocab.targetLanguageCode);
                const content =
                    item.questionType === 'source'
                        ? `What is the translation of '${item.vocab.textSource}' in ${targetLanguageName}?`
                        : `What is the translation of '${item.selectedTarget}' in ${sourceLanguageName}?`;
                const correctAnswer = item.questionType === 'source' ? item.selectedTarget : item.vocab.textSource;

                return {
                    ...item,
                    sourceLanguageName,
                    targetLanguageName,
                    correctAnswer,
                    content,
                };
            }),
        );
    }

    private async generateBatchQuestions(vocabItems: PreparedVocabItem[], userId?: string, call: AiCallOptions = {}): Promise<MultipleChoiceQuestion[]> {
        if (vocabItems.length === 0) {
            return [];
        }

        const vocabDetails = vocabItems
            .map((item, idx) => {
                const targetTexts = (item.vocab.textTargets ?? []).map((tt: TextTargetRecord) => tt.textTarget).join(', ');
                return JSON.stringify({
                    vocabIndex: idx,
                    source: item.vocab.textSource,
                    targets: targetTexts,
                    questionType: item.questionType === 'source' ? 'textTarget' : 'textSource',
                    content: item.content,
                    correctAnswer: item.correctAnswer,
                    sourceLanguage: item.sourceLanguageName,
                    targetLanguage: item.targetLanguageName,
                });
            })
            .join('\n');

        const prompt = `
Return a JSON object only, with the array under the "items" key.
Generate ${vocabItems.length} multiple choice questions from the items below.
Each item already contains the exact question content, type, and correct answer.
Use exactly ${AI_CONFIG.questionCount} options per question.
Each option must be a real answer string, not letters, placeholders, tags, XML, or variables.
Do not use values like A/B/C/D, correct_answer, wrong_option_1, or <...>.
Each option object must use the answer text for both "label" and "value".

Items:
${vocabDetails}

Required output shape:
{ "items": [
  {
    "vocabIndex": 0,
    "type": "textTarget",
    "content": "question text",
    "options": [
      {"label": "answer text", "value": "answer text"}
    ],
    "correctAnswer": "answer text"
  }
]}

Return JSON only. No prose. No markdown. No comments.
`;

        const text = await this.aiTaskRunner.run(AI_TASK.MULTIPLE_CHOICE_GENERATION, userId, call, async ({ provider, options }) =>
            provider.generateContent(prompt, userId, { json: true, ...options }),
        );

        // The stored type comes from the question this code asked, not from the AI's echo of the type.
        const batchResponse = unwrapItems(this.parseReplyOrLog(text), isAiChoiceItem).map((item) => {
            const prepared = vocabItems[item.vocabIndex];
            return prepared ? { ...item, type: multipleChoiceType(prepared.questionType === 'source') } : item;
        });
        const { questions, droppedQuestions } = buildChoiceQuestions(batchResponse, vocabItems.length);
        droppedQuestions.forEach(({ vocabIndex, reason }) => {
            this.logger.warn(`Dropped multiple-choice question for vocabIndex ${vocabIndex}: ${reason}`);
        });

        return questions.map(
            (question): MultipleChoiceQuestion => ({
                correctAnswer: question.correctAnswer,
                type: question.type as MultipleChoiceQuestion['type'],
                content: question.content,
                options: question.options,
            }),
        );
    }

    /** Parses the AI reply. On failure, logs the start of the raw reply so the bad shape can be seen. */
    private parseReplyOrLog(text: string): unknown {
        const preview = text.slice(0, AiMultipleChoiceService.RAW_REPLY_LOG_LENGTH).replace(/\s+/g, ' ');
        try {
            const parsed = parseJsonOrThrow<unknown>(text);
            if (!findItemArray(parsed)) {
                this.logger.warn(`Multiple-choice reply has no items array. Raw reply (first ${AiMultipleChoiceService.RAW_REPLY_LOG_LENGTH} chars): ${preview}`);
            }
            return parsed;
        } catch (error: unknown) {
            this.logger.warn(`Multiple-choice reply is not valid JSON. Raw reply (first ${AiMultipleChoiceService.RAW_REPLY_LOG_LENGTH} chars): ${preview}`);
            throw error;
        }
    }
}
