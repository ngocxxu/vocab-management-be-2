import type { AiCallOptions } from '../providers/ai-provider.interface';
import { LoggerService, RedisService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { askSourceFlags, clozeType, FillInBlankDirection, VocabWithTextTargets } from '../../vocab-trainer/utils';
import { AI_TASK } from '../constants/ai-task.constant';
import { AiGenerationException } from '../exceptions';
import { AiBatchRunOptions, clearGenerationBatchCache, runAiBatches } from '../utils/ai-batch.util';
import { unwrapItems } from '../utils/ai-items.util';
import { parseJsonOrThrow } from '../utils/ai-json.util';
import { VocabForTextTargets } from '../utils/ai-text-types.util';
import { buildChoiceQuestions, isAiChoiceItem } from '../utils/choice-question.util';
import { AI_CONFIG } from '../utils/const.util';
import { MultipleChoiceQuestion } from '../utils/type.util';
import { AiLanguageNameService } from './ai-language-name.service';
import { AiTaskRunner } from './ai-task-runner.service';

type PreparedGapItem = {
    correctAnswer: string;
    languageName: string;
    /** True when the sentence is in the source language and its answer is the source word. */
    asksSource: boolean;
};

/**
 * Generates "fill in the blank" multiple choice (cloze) questions:
 * AI produces a natural sentence containing a `___` gap plus 4 answer options,
 * the user picks the option that fills the gap. Scored locally like multiple choice.
 */
@Injectable()
export class AiFillInBlankChoiceService {
    private static readonly GENERATION_BATCH_SIZE = 3;
    private static readonly GAP_PLACEHOLDER = '___';

    public constructor(
        private readonly aiTaskRunner: AiTaskRunner,
        private readonly languageNameService: AiLanguageNameService,
        private readonly logger: LoggerService,
        private readonly redis: RedisService,
    ) {}

    /** `direction` is the user's Classic setting. MIXED is the setting's own default. */
    public async generateFillInBlankChoiceQuestions(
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

        const batches: PreparedGapItem[][] = [];
        for (let index = 0; index < preparedItems.length; index += AiFillInBlankChoiceService.GENERATION_BATCH_SIZE) {
            batches.push(preparedItems.slice(index, index + AiFillInBlankChoiceService.GENERATION_BATCH_SIZE));
        }

        const scope = 'fill-in-blank-choice';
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
            throw new AiGenerationException('AI returned no usable fill-in-the-blank questions');
        }

        // The run finished, so the next run for this trainer must build new questions, not reuse these batches
        await clearGenerationBatchCache(this.redis, runOptions.jobKey, scope);

        return questions;
    }

    private async prepareVocabItems(vocabList: VocabWithTextTargets[], direction: FillInBlankDirection): Promise<PreparedGapItem[]> {
        const vocabs = vocabList as unknown as VocabForTextTargets[];
        const asksSource = askSourceFlags(vocabs.length, direction);

        return Promise.all(
            vocabs.map(async (vocab, index) => {
                const targets = vocab.textTargets ?? [];
                // A word with no translation has no target-language answer, so its sentence stays in the source language.
                const isSource = asksSource[index] || targets.length === 0;
                const selectedTarget = targets[Math.floor(Math.random() * targets.length)];
                const languageName = await this.languageNameService.getLanguageName(isSource ? vocab.sourceLanguageCode : vocab.targetLanguageCode);

                return {
                    correctAnswer: isSource ? vocab.textSource : (selectedTarget?.textTarget ?? ''),
                    languageName,
                    asksSource: isSource,
                };
            }),
        );
    }

    private async generateBatchQuestions(vocabItems: PreparedGapItem[], userId?: string, call: AiCallOptions = {}): Promise<MultipleChoiceQuestion[]> {
        if (vocabItems.length === 0) {
            return [];
        }

        const vocabDetails = vocabItems
            .map((item, idx) =>
                JSON.stringify({
                    vocabIndex: idx,
                    correctAnswer: item.correctAnswer,
                    language: item.languageName,
                }),
            )
            .join('\n');

        const prompt = `
Return a JSON object only, with the array under the "items" key.
Generate ${vocabItems.length} fill-in-the-blank (cloze) multiple choice questions from the items below.
For each item, write ONE natural, meaningful sentence in "language" that uses "correctAnswer" in context,
then replace exactly that word/phrase with the placeholder "${AiFillInBlankChoiceService.GAP_PLACEHOLDER}".
The sentence in "content" MUST contain the placeholder "${AiFillInBlankChoiceService.GAP_PLACEHOLDER}" exactly once.
Provide exactly ${AI_CONFIG.questionCount} options per question: the correct answer plus plausible wrong words in the SAME language.
Each option must be a real answer string, not letters, placeholders, tags, XML, or variables.
Do not use values like A/B/C/D, correct_answer, wrong_option_1, or <...>.
Each option object must use the answer text for both "label" and "value".
"correctAnswer" must be exactly equal to one option value and must fill the "${AiFillInBlankChoiceService.GAP_PLACEHOLDER}" naturally.
The answer word/phrase must appear ONLY at the "${AiFillInBlankChoiceService.GAP_PLACEHOLDER}" gap, never elsewhere in the sentence.
The sentence context must make "correctAnswer" the ONLY correct fit; every wrong option must be clearly incorrect in that
specific sentence (wrong meaning, wrong grammar, or contradicting the context) — not just generically plausible.
Prefer a sentence with enough specific context to rule out every wrong option, not a generic sentence many words could complete.

Items:
${vocabDetails}

Required output shape:
{ "items": [
  {
    "vocabIndex": 0,
    "content": "sentence with a ${AiFillInBlankChoiceService.GAP_PLACEHOLDER} gap",
    "options": [
      {"label": "answer text", "value": "answer text"}
    ],
    "correctAnswer": "answer text"
  }
]}

Return JSON only. No prose. No markdown. No comments.
`;

        const text = await this.aiTaskRunner.run(AI_TASK.FILL_IN_BLANK_CHOICE_GENERATION, userId, call, async ({ provider, options }) =>
            provider.generateContent(prompt, userId, { json: true, ...options }),
        );

        // The stored type comes from the question this code asked, not from the AI's echo of the type.
        const batchResponse = unwrapItems(parseJsonOrThrow<unknown>(text), isAiChoiceItem).map((item) => {
            const prepared = vocabItems[item.vocabIndex];
            return prepared ? { ...item, type: clozeType(prepared.asksSource) } : item;
        });
        const { questions, droppedQuestions } = buildChoiceQuestions(batchResponse, vocabItems.length);
        droppedQuestions.forEach(({ vocabIndex, reason }) => {
            this.logger.warn(`Dropped choice question for vocabIndex ${vocabIndex}: ${reason}`);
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
}
