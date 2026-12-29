import { Injectable } from '@nestjs/common';
import { TrainerMode, TrainerStatus, User, VocabTrainer, VocabTrainerAttempt } from '@prisma/client';
import { AiService } from '../../ai/services/ai.service';
import { AdminGradingStateDto, FlagGradingInput } from '../dto';
import { VocabTrainerBadRequestException, VocabTrainerConflictException, VocabTrainerNotFoundException } from '../exceptions';
import { VocabTrainerMapper } from '../mappers';
import { VocabTrainerRepository } from '../repositories';
import { ATTEMPT_KIND, GRADING_STATUS, toRegradePayload } from '../utils';
import { regradePassChange } from '../utils/pass-rules.util';

/**
 * Admin grading tools (#67). An admin flags a graded fill-in-blank submit as wrong, then regrades it once for the learner.
 * The regrade grades the stored answers again and replaces the results.
 * The Pass count moves by one when the verdict flips (regradePassChange). The streak, reminders and mastery stay as they were.
 * A regrade that would complete the trainer is refused.
 * Every query is scoped to the learner (`userId`), the owner of the trainer the admin points at.
 */
@Injectable()
export class VocabTrainerAdminGradingService {
    private readonly vocabTrainerMapper = new VocabTrainerMapper();

    public constructor(
        private readonly vocabTrainerRepository: VocabTrainerRepository,
        private readonly aiService: AiService,
    ) {}

    public async getState(userId: string, trainerId: string): Promise<AdminGradingStateDto> {
        const { attempt } = await this.findSubmit(userId, trainerId);

        return this.vocabTrainerMapper.toAdminGradingState(attempt);
    }

    public async flag(admin: User, userId: string, trainerId: string, input: FlagGradingInput): Promise<AdminGradingStateDto> {
        const { attempt } = await this.findSubmit(userId, trainerId);
        this.assertFillInBlank(attempt);
        if (attempt.gradingStatus !== GRADING_STATUS.GRADED) {
            throw new VocabTrainerConflictException('Only a graded submit can be flagged');
        }

        const flaggedAt = new Date();
        const flagged = await this.vocabTrainerRepository.flagAttemptGrading(trainerId, userId, {
            reason: input.reason,
            flaggedByUserId: admin.id,
            flaggedAt,
        });
        if (flagged === 0) {
            throw new VocabTrainerConflictException('This submit changed while it was flagged. Reload and try again');
        }

        return this.vocabTrainerMapper.toAdminGradingState({
            ...attempt,
            gradingFlaggedAt: flaggedAt,
            gradingFlagReason: input.reason,
            gradingFlaggedByUserId: admin.id,
            gradingAdminRegradedAt: null,
        });
    }

    public async regrade(userId: string, trainerId: string): Promise<AdminGradingStateDto> {
        // These checks are early answers only. The claim under the job lock is the one that counts.
        const { trainer, attempt } = await this.findSubmit(userId, trainerId);
        this.assertFillInBlank(attempt);
        if (attempt.gradingFlaggedAt === null) {
            throw new VocabTrainerConflictException('Flag the submit before you regrade it');
        }
        if (attempt.gradingAdminRegradedAt !== null) {
            throw new VocabTrainerConflictException('This flag already has its regrade. Flag the submit again to regrade it');
        }
        if (attempt.gradingStatus !== GRADING_STATUS.GRADED) {
            throw new VocabTrainerConflictException('Only a graded submit can be regraded');
        }

        // Worst case: the regrade passes. A pass that would complete the trainer is refused now, before the AI runs (#67).
        const change = regradePassChange({
            counts: attempt.countsAsAttempt,
            previousPassed: trainer.status === TrainerStatus.PASSED,
            passed: true,
            passes: trainer.reminderRepeat,
            maxRepeat: trainer.reminderMaxRepeat,
        });
        if (change.completes) {
            throw new VocabTrainerConflictException('A regrade that passes would complete this trainer. Nothing was queued');
        }

        const { jobId } = await this.aiService.queueRegrade({
            userId,
            vocabTrainerId: trainerId,
            jobType: 'fill-in-blank',
            queueName: 'fill-in-blank-evaluation',
            claim: async () => {
                const claimed = await this.vocabTrainerRepository.claimAttemptAdminRegrade(trainerId, userId);
                if (!claimed) {
                    throw new VocabTrainerConflictException('This submit cannot be regraded now');
                }

                return { payload: { ...toRegradePayload(claimed.attempt), adminRegrade: true }, rollback: claimed.rollback };
            },
        });

        const { attempt: refreshed } = await this.findSubmit(userId, trainerId);

        return this.vocabTrainerMapper.toAdminGradingState(refreshed, jobId);
    }

    /** The learner's trainer and its latest submit. Throws when the trainer is not theirs, is an FSRS trainer, or has no submit. */
    private async findSubmit(userId: string, trainerId: string): Promise<{ trainer: VocabTrainer; attempt: VocabTrainerAttempt }> {
        const trainer = await this.vocabTrainerRepository.findById(trainerId, userId);
        if (!trainer) {
            throw new VocabTrainerNotFoundException(trainerId);
        }
        if (trainer.mode === TrainerMode.FSRS) {
            throw new VocabTrainerBadRequestException('An FSRS trainer is reviewed through the FSRS review API, not submitted as an exam');
        }

        const attempt = await this.vocabTrainerRepository.findAttemptByTrainerId(trainerId, userId);
        if (!attempt) {
            throw new VocabTrainerConflictException('This trainer has no AI-graded submit');
        }

        return { trainer, attempt };
    }

    private assertFillInBlank(attempt: Pick<VocabTrainerAttempt, 'kind'>): void {
        if (attempt.kind !== ATTEMPT_KIND.FILL_IN_BLANK) {
            throw new VocabTrainerBadRequestException('Only a fill-in-blank submit can be graded by an admin');
        }
    }
}
