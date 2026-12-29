import type { TrainerQueueState } from '@/domains/ai/dto/active-vocab-trainer-job.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FsrsDirection, TrainerMode, TrainerStatus, VocabTrainer, VocabTrainerWord, VocabTrainerResult, QuestionType } from '@prisma/client';
import { JsonValue } from '@prisma/client/runtime/library';
import { shuffleArray } from '../utils';
import { AttemptSummary, GradingStatus, REGRADE_LIMIT } from '../utils/attempt-snapshot.util';
import { keepsSubmittedFillInBlank } from '../utils/fill-in-blank-direction.util';
import { isReminderPromptPending, PASS_RULES } from '../utils/pass-rules.util';
import { isExamStale } from '../utils/saved-questions.util';
import { isWordsLocked } from '../utils/word-lock.util';
import { FillInBlankChoiceQuestionDto } from './fill-in-blank-choice-question.dto';
import { FillInBlankQuestionDto } from './fill-in-blank-question.dto';
import { FlipCardQuestionDto } from './flip-card-question.dto';
import { MultipleChoiceQuestionDto } from './multiple-choice-question.dto';
import { VocabTrainerResultDto } from './vocab-trainer-result.dto';
import { VocabTrainerWordDto } from './vocab-trainer-word.dto';

export class DialogueMarkDto {
    @ApiProperty({ description: 'Index of the dialogue line in questionAnswers, starting at 0' })
    public turnIndex: number;

    @ApiProperty({ description: 'Start offset of the phrase in that line (UTF-16 index)' })
    public start: number;

    @ApiProperty({ description: 'End offset of the phrase in that line (exclusive)' })
    public end: number;

    @ApiProperty({ description: 'The matched target phrase, as written in the line' })
    public word: string;
}

/**
 * True when the saved questions are the ones the exam opens with: some exist and they are not stale (see isExamStale).
 * Same rule as GET exam, which regenerates stale questions. The list uses it to show Start exam, not Create test.
 * A submitted fill-in-the-blank set stays usable (Keep set), so it is never made again.
 */
const canOpenSavedQuestions = (entity: Pick<VocabTrainer, 'questionType' | 'lastExamSubmittedAt' | 'questionsGeneratedAt'> & { questionAnswers?: JsonValue[] }): boolean =>
    (entity.questionAnswers?.length ?? 0) > 0 && (!isExamStale(entity) || keepsSubmittedFillInBlank(entity));

export class VocabTrainerDto {
    @ApiProperty({ description: 'Unique identifier for the vocab trainer' })
    public id: string;

    @ApiProperty({ description: 'Name of the vocab trainer' })
    public name: string;

    @ApiProperty({ description: 'Status of the trainer' })
    public status: TrainerStatus;

    @ApiProperty({ description: 'Type of questions for this trainer', enum: QuestionType })
    public questionType: QuestionType;

    @ApiProperty({ description: 'Reminder time of the trainer' })
    public reminderTime: number;

    @ApiProperty({ description: 'Count time' })
    public countTime: number;

    @ApiProperty({ description: 'Set count time' })
    public setCountTime: number;

    @ApiProperty({ description: 'Reminder disabled' })
    public reminderDisabled: boolean;

    @ApiProperty({ description: 'Reminder repeat' })
    public reminderRepeat: number;

    @ApiProperty({ description: 'Last reminder date' })
    public reminderLastRemind: Date;

    @ApiProperty({ description: 'Classic: days until the next reminder (X)' })
    public reminderSpacingDays: number;

    @ApiProperty({ description: 'Classic: Passes that complete the trainer (T)' })
    public reminderMaxRepeat: number;

    @ApiProperty({ description: 'Classic: the user must answer whether to keep reminders on (the fail streak reached the prompt limit)' })
    public reminderPromptPending: boolean;

    @ApiProperty({ description: 'Classic: counted failed attempts in a row that ask the reminder question' })
    public reminderFailStreakForPrompt: number;

    @ApiProperty({ description: 'Learning mode', enum: TrainerMode })
    public mode: TrainerMode;

    @ApiProperty({ description: 'FSRS: target recall probability at review time' })
    public fsrsDesiredRetention: number;

    @ApiProperty({ description: 'FSRS: longest gap between reviews, in days' })
    public fsrsMaximumInterval: number;

    @ApiProperty({ description: 'FSRS: max new words introduced per day; null = unlimited', nullable: true, type: Number })
    public fsrsNewPerDay: number | null;

    @ApiProperty({ description: 'FSRS: directions that get a card', enum: FsrsDirection, isArray: true })
    public fsrsDirections: FsrsDirection[];

    @ApiProperty({ description: 'FSRS: end of the cycle; null = no end', nullable: true, type: Date })
    public fsrsEndsAt: Date | null;

    @ApiProperty({ description: 'FSRS: words that got no card because they have no translation yet (only set on create/update)', required: false, type: [String] })
    public fsrsSkippedVocabIds?: string[];

    @ApiProperty({ description: 'Only on the response of a Classic create that was split: ids of every trainer made from the pick, in order', required: false, type: [String] })
    public splitTrainerIds?: string[];

    @ApiProperty({ description: 'Time of the latest AI-graded submit (fill-in-blank or audio); null when there is none', nullable: true, type: Date })
    public lastSubmittedAt: Date | null;

    @ApiProperty({ description: 'True when the words cannot change: a Classic test that was already submitted. Changing them is refused (409).', type: Boolean })
    public wordsLocked: boolean;

    @ApiProperty({
        description: 'Grading state of the latest AI-graded submit. grading_failed can be regraded (see regradeCount). null when there is none',
        nullable: true,
        enum: ['grading', 'graded', 'grading_failed'],
    })
    public gradingStatus: GradingStatus | null;

    @ApiProperty({ description: `How many regrades the latest submit has used (0 to ${REGRADE_LIMIT})` })
    public regradeCount: number;

    @ApiProperty({
        description: 'True once the learner has opened the graded result of the latest AI-graded submit. False when not yet seen, or when there is no submit',
    })
    public isResultSeen: boolean;

    @ApiPropertyOptional({
        nullable: true,
        type: Object,
        description:
            'Queue state of the active AI job of the caller: `queued` (with estimateSeconds) or `running` (with progress). null when no job is active. Set by the list only.',
    })
    public queue: TrainerQueueState | null = null;

    @ApiProperty({
        description: 'True when the saved questions are ready to take (none submitted since they were made). The list uses it to show Start exam instead of Create test.',
    })
    public hasUsableQuestions: boolean;

    @ApiProperty({ description: 'User ID', example: 'string' })
    public userId: string;

    @ApiProperty({ description: 'Created at' })
    public createdAt: Date;

    @ApiProperty({ description: 'Updated at' })
    public updatedAt: Date;

    @ApiProperty({
        description: 'Assignments of vocabularies to this trainer',
        type: [VocabTrainerWordDto],
        required: false,
    })
    public vocabAssignments?: VocabTrainerWordDto[];

    @ApiProperty({
        description: 'Results for this trainer',
        type: [VocabTrainerResultDto],
        required: false,
    })
    public results?: VocabTrainerResultDto[];

    @ApiProperty({
        description: 'AI-generated questions for this trainer',
        type: [MultipleChoiceQuestionDto, FlipCardQuestionDto, FillInBlankQuestionDto],
        required: false,
    })
    public questionAnswers?: (MultipleChoiceQuestionDto | FlipCardQuestionDto | FillInBlankQuestionDto | { speaker: string; text: string })[];

    @ApiProperty({
        description: 'English (source) words of a translation-audio exam, in trainer order. Set on the exam GET only.',
        type: [String],
        required: false,
    })
    public sourceWords?: string[];

    @ApiProperty({
        description: 'Target phrases found in each dialogue line of a translation-audio exam. Set on the exam GET only.',
        type: [DialogueMarkDto],
        required: false,
    })
    public dialogueMarks?: DialogueMarkDto[];

    @ApiProperty({
        description: 'Language code of the answers in a translation-audio exam (the learner answers in this language). Set on the exam GET only.',
        type: String,
        nullable: true,
        required: false,
    })
    public sourceLanguageCode?: string | null;

    @ApiProperty({
        description: 'Language code of the dialogue in a translation-audio exam (the learner translates from this language). Set on the exam GET only.',
        type: String,
        nullable: true,
        required: false,
    })
    public targetLanguageCode?: string | null;

    @ApiProperty({
        description: 'Job ID for async question generation (only present when questions are being generated)',
        required: false,
    })
    public jobId?: string;

    public constructor(
        entity: VocabTrainer & {
            vocabAssignments?: VocabTrainerWord[];
            results?: VocabTrainerResult[];
            attempt?: AttemptSummary | null;
            questionAnswers?: JsonValue[];
            jobId?: string;
        },
    ) {
        const isMultipleChoice = entity.questionType === QuestionType.MULTIPLE_CHOICE;
        const isFillInBlank = entity.questionType === QuestionType.FILL_IN_THE_BLANK;
        const isFillInBlankChoice = entity.questionType === QuestionType.FILL_IN_BLANK_CHOICE;
        const isTranslationAudio = entity.questionType === QuestionType.TRANSLATION_AUDIO;

        this.id = entity.id;
        this.name = entity.name;
        this.status = entity.status;
        this.questionType = entity.questionType;
        this.reminderTime = entity.reminderTime;
        this.countTime = entity.countTime;
        this.setCountTime = entity.setCountTime;
        this.reminderDisabled = entity.reminderDisabled;
        this.reminderRepeat = entity.reminderRepeat;
        this.reminderLastRemind = entity.reminderLastRemind;
        this.reminderSpacingDays = entity.reminderSpacingDays;
        this.reminderMaxRepeat = entity.reminderMaxRepeat;
        this.reminderPromptPending = isReminderPromptPending(entity);
        this.reminderFailStreakForPrompt = PASS_RULES.failStreakForPrompt;
        this.mode = entity.mode;
        this.fsrsDesiredRetention = entity.fsrsDesiredRetention;
        this.fsrsMaximumInterval = entity.fsrsMaximumInterval;
        this.fsrsNewPerDay = entity.fsrsNewPerDay;
        this.fsrsDirections = entity.fsrsDirections;
        this.fsrsEndsAt = entity.fsrsEndsAt;
        this.userId = entity.userId;
        this.createdAt = entity.createdAt;
        this.updatedAt = entity.updatedAt;
        this.vocabAssignments = entity.vocabAssignments?.map((a) => new VocabTrainerWordDto(a));
        this.results = entity.results?.map((r) => new VocabTrainerResultDto(r));
        this.jobId = entity.jobId;
        this.lastSubmittedAt = entity.attempt?.submittedAt ?? null;
        this.wordsLocked = isWordsLocked(entity);
        this.gradingStatus = (entity.attempt?.gradingStatus as GradingStatus | undefined) ?? null;
        this.regradeCount = entity.attempt?.regradeCount ?? 0;
        this.isResultSeen = Boolean(entity.attempt?.resultSeenAt);
        this.hasUsableQuestions = canOpenSavedQuestions(entity);

        if (isTranslationAudio) {
            this.questionAnswers = entity.questionAnswers as Array<{
                speaker: string;
                text: string;
            }>;
        } else {
            const questions = entity.questionAnswers?.length
                ? entity.questionAnswers.map((q) => {
                      if (isMultipleChoice) {
                          return new MultipleChoiceQuestionDto(q as unknown as MultipleChoiceQuestionDto);
                      } else if (isFillInBlank) {
                          return new FillInBlankQuestionDto(q as unknown as FillInBlankQuestionDto);
                      } else if (isFillInBlankChoice) {
                          return new FillInBlankChoiceQuestionDto(q as unknown as FillInBlankChoiceQuestionDto);
                      } else {
                          return new FlipCardQuestionDto(q as unknown as FlipCardQuestionDto);
                      }
                  })
                : [];
            // #67: these types are paired with the saved questions by position, so they keep the saved order. Shuffling happens once, when the questions are saved.
            this.questionAnswers = isMultipleChoice || isFillInBlank || isFillInBlankChoice ? questions : shuffleArray(questions);
        }
    }
}
