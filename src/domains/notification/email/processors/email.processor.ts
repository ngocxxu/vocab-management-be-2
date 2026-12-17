import { EMAIL_REMINDER_JOB_CONCURRENCY } from '@/queues/config/queue.config';
import { captureSentryException, LoggerService } from '@/shared';
import { Process, Processor } from '@nestjs/bull';
import { ReminderSchedule, ReminderScheduleKind, ReminderScheduleStatus } from '@prisma/client';
import type { Job } from 'bull';
import { ReminderScheduleRepository } from '../../../reminder/repositories/reminder-schedule.repository';
import { FsrsReminderService } from '../../../reminder/services/fsrs-reminder.service';
import { ReminderInAppNotificationService } from '../../../reminder/services/reminder-in-app-notification.service';
import { ReminderSendGuardService } from '../../../reminder/services/reminder-send-guard.service';
import { ActedCheckRegistry } from '../../../reminder/strategies/acted-check.registry';
import { EEmailReminderType, EEmailTemplate, EReminderType } from '../../../reminder/utils';
import { decideReminderRetry } from '../../../reminder/utils/reminder-retry.util';
import { EmailService } from '../services';
import { EmailJobData, ReminderScheduleEmailJobData, TemplateData } from '../utils/type';

@Processor(EReminderType.EMAIL_REMINDER)
export class EmailProcessor {
    public constructor(
        private readonly emailService: EmailService,
        private readonly logger: LoggerService,
        private readonly reminderScheduleRepository: ReminderScheduleRepository,
        private readonly actedCheckRegistry: ActedCheckRegistry,
        private readonly fsrsReminderService: FsrsReminderService,
        private readonly reminderInAppNotificationService: ReminderInAppNotificationService,
        private readonly reminderSendGuardService: ReminderSendGuardService,
    ) {}

    @Process({
        name: EEmailReminderType.SEND_REMINDER,
        concurrency: EMAIL_REMINDER_JOB_CONCURRENCY.templateEmail,
    })
    public async handleReminderEmail(job: Job<EmailJobData>) {
        const { userEmail, reminderType, templateName, data } = job.data;

        try {
            await this.emailService.sendReminderEmail(userEmail, reminderType, templateName, data);
            this.logger.info(`Email sent successfully to ${userEmail} with reminder type: ${reminderType}`);
        } catch (error) {
            this.logger.error(`Failed to send email: ${error}`);
            throw error;
        }
    }

    @Process({
        name: EEmailReminderType.SEND_REMINDER_SCHEDULE,
        concurrency: EMAIL_REMINDER_JOB_CONCURRENCY.scheduleEmail,
    })
    public async handleReminderScheduleEmail(job: Job<ReminderScheduleEmailJobData>) {
        const { scheduleId } = job.data;
        const row = await this.reminderScheduleRepository.findById(scheduleId);
        if (!row) {
            this.logger.warn(`Reminder schedule ${scheduleId} not found`);
            return;
        }

        if (row.status !== ReminderScheduleStatus.QUEUED && row.status !== ReminderScheduleStatus.PENDING) {
            if (row.status === ReminderScheduleStatus.CANCELLED || row.status === ReminderScheduleStatus.EXPIRED) {
                this.logSkipped(row, row.cancelReason ?? row.status.toLowerCase());
                return;
            }
            if (row.status === ReminderScheduleStatus.SENT) {
                return;
            }
            this.logger.warn(`Reminder schedule ${scheduleId} unexpected status ${row.status}, skipping`);
            return;
        }

        if (row.status === ReminderScheduleStatus.PENDING) {
            const moved = await this.reminderScheduleRepository.transitionStatus(row.id, ReminderScheduleStatus.PENDING, ReminderScheduleStatus.QUEUED);
            if (!moved) {
                await this.logIfCancelledSinceRead(scheduleId);
                return;
            }
        }

        const casOk = await this.reminderScheduleRepository.transitionStatus(row.id, ReminderScheduleStatus.QUEUED, ReminderScheduleStatus.SENDING);
        if (!casOk) {
            await this.logIfCancelledSinceRead(scheduleId);
            return;
        }

        const fresh = await this.reminderScheduleRepository.findById(scheduleId);
        if (!fresh) {
            return;
        }

        if (fresh.reminderType === ReminderScheduleKind.ESCALATION && fresh.actedCheckAfter) {
            const acted = await this.actedCheckRegistry.hasActedSince(fresh.entityType, fresh.entityId, fresh.actedCheckAfter);
            if (acted) {
                const reason = 'user_acted_before_send';
                if (fresh.initialReminderId) {
                    await this.reminderScheduleRepository.cancelSiblingEscalations(fresh.initialReminderId, fresh.id);
                }
                await this.reminderScheduleRepository.transitionStatus(fresh.id, ReminderScheduleStatus.SENDING, ReminderScheduleStatus.CANCELLED, {
                    cancelledAt: new Date(),
                    cancelledBy: 'system',
                    cancelReason: reason,
                    completedAt: new Date(),
                });
                this.logSkipped(fresh, reason);
                return;
            }
        }

        // The row can be QUEUED while its trainer or its user changed: such a reminder is cancelled, not sent.
        const guard = await this.reminderSendGuardService.check(fresh);
        if (!guard.send) {
            const cancelledAt = new Date();
            await this.reminderScheduleRepository.transitionStatus(fresh.id, ReminderScheduleStatus.SENDING, ReminderScheduleStatus.CANCELLED, {
                cancelledAt,
                cancelledBy: 'system',
                cancelReason: guard.reason,
                completedAt: cancelledAt,
            });
            this.logSkipped(fresh, guard.reason);
            return;
        }

        let data = fresh.payload as TemplateData;
        const isFsrsDue = fresh.template === (EEmailTemplate.FSRS_DUE_REMINDER as string);
        if (isFsrsDue) {
            // What is due is counted now, not when the reminder was planned.
            try {
                const prepared = await this.fsrsReminderService.prepareSend(fresh);
                if (!prepared.send) {
                    const cancelledAt = new Date();
                    await this.reminderScheduleRepository.transitionStatus(fresh.id, ReminderScheduleStatus.SENDING, ReminderScheduleStatus.CANCELLED, {
                        cancelledAt,
                        cancelledBy: 'system',
                        cancelReason: prepared.reason,
                        completedAt: cancelledAt,
                    });
                    this.logSkipped(fresh, prepared.reason);
                    await this.planNextFsrsReminder(fresh);
                    return;
                }
                data = prepared.data;
            } catch (error: unknown) {
                await this.handleSendFailure(fresh.id, fresh.attempt, error);
                return;
            }
        }
        const reminderTitle = 'Vocab Trainer';
        // The schedule id is the idempotency key for every reminder, so a retry cannot send the email twice.
        // Each FSRS daily reminder is its own schedule row, so the key is never reused for a new message.
        const idempotencyKey = fresh.id;

        try {
            await this.emailService.sendReminderEmail(fresh.recipient, reminderTitle, fresh.template, data, idempotencyKey);
        } catch (error: unknown) {
            await this.handleSendFailure(fresh.id, fresh.attempt, error);
            return;
        }

        const sentAt = new Date();
        const markedSent = await this.reminderScheduleRepository.inTransaction(async (tx) => {
            const updatedCount = await this.reminderScheduleRepository.markSentIfStillSending(tx, fresh.id, sentAt);
            if (updatedCount !== 1) {
                return false;
            }
            if (fresh.reminderType === ReminderScheduleKind.INITIAL) {
                const initial = await this.reminderScheduleRepository.findByIdWithClient(tx, fresh.id);
                if (initial) {
                    await this.reminderScheduleRepository.createEscalationsForInitial(tx, initial, sentAt);
                }
            }
            return true;
        });

        // The bell row follows the real send, and only the worker that won the SENT update creates it.
        if (markedSent) {
            await this.reminderInAppNotificationService.notifyReminderSent(fresh);
        }

        if (isFsrsDue) {
            await this.planNextFsrsReminder(fresh);
        }
    }

    /** One info line per skipped Reminder: schedule id, entity id and the reason it was cancelled instead of sent. */
    private logSkipped(schedule: ReminderSchedule, reason: string): void {
        this.logger.info(`Reminder skipped: schedule ${schedule.id}, entity ${schedule.entityId}, reason ${reason}`);
    }

    /** A cancel can land after the first read and before the status change. Log that case; stay silent when another worker took the row. */
    private async logIfCancelledSinceRead(scheduleId: string): Promise<void> {
        const current = await this.reminderScheduleRepository.findById(scheduleId);
        if (!current) {
            return;
        }
        if (current.status === ReminderScheduleStatus.CANCELLED || current.status === ReminderScheduleStatus.EXPIRED) {
            this.logSkipped(current, current.cancelReason ?? current.status.toLowerCase());
        }
    }

    /** The next reminder is planned once this one is done: tomorrow if work is still waiting, none after 3 ignored emails. */
    private async planNextFsrsReminder(row: ReminderSchedule): Promise<void> {
        if (row.userId && row.entityId) {
            await this.fsrsReminderService.sync(row.userId, row.entityId);
        }
    }

    private async handleSendFailure(scheduleId: string, attempt: number, error: unknown): Promise<void> {
        const msg = error instanceof Error ? error.message : String(error);
        const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
        const status = error instanceof Error ? (error as Error & { statusCode?: number | null }).statusCode : undefined;
        // 400 and 422 mean the request itself is wrong: the same request fails again, so it is terminal at once.
        // A 429, a 409, a 5xx or no status at all is worth a retry.
        const cannotRetry = status === 400 || status === 422 || code === 'EENVELOPE';
        const decision = decideReminderRetry(attempt, new Date(), cannotRetry);

        await this.reminderScheduleRepository.recordFailedAttempt(
            scheduleId,
            ReminderScheduleStatus.SENDING,
            decision,
            code ?? (decision.terminal ? 'send_failed' : 'retryable'),
            msg,
        );
        if (!decision.terminal) {
            return;
        }

        this.logger.error(`Reminder ${scheduleId} terminal failure: ${msg}`);
        captureSentryException(error, {
            tags: {
                'queue.name': EReminderType.EMAIL_REMINDER,
                'reminder.schedule_id': scheduleId,
            },
            contexts: {
                reminder_email_failure: {
                    scheduleId,
                    attempt,
                    nextAttempt: decision.nextAttempt,
                    code: code ?? 'send_failed',
                    terminal: true,
                },
            },
        });
    }
}
