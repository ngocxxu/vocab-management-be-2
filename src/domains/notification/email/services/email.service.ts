import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import { Injectable } from '@nestjs/common';
import { MailProvider } from '../providers';
import { EmailTemplates } from '../templates/email.templates';
import { TemplateData } from '../utils/type';

@Injectable()
export class EmailService {
    public constructor(
        private readonly mailProvider: MailProvider,
        private readonly logger: LoggerService,
    ) {}

    public async sendReminderEmail(userEmail: string, reminderType: string, templateName: string, data: TemplateData, idempotencyKey?: string) {
        try {
            this.logger.info(`📤 Sending ${templateName} email`);

            await this.mailProvider.sendMail({
                from: '"Vocab Management" <support@mail.ngocquach.com>',
                to: userEmail,
                subject: `[Reminder]: ${reminderType}`,
                html: EmailTemplates.render(templateName, data),
                idempotencyKey,
            });
        } catch (error) {
            this.logger.error(`❌ Failed to send email: ${describeError(error)}`);
            throw error;
        }
    }
}
