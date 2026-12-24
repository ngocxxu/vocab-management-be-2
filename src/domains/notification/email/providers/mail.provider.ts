import { LoggerService } from '@/shared/services/logger.service';
import { externalBreakerOptions } from '@/shared/utils/circuit-breaker.util';
import { Injectable } from '@nestjs/common';
import CircuitBreaker from 'opossum';
import { Resend } from 'resend';

/** Resend answers a failed send with an `error` value, not a throw. Sends are guarded so a Resend outage fails fast. */
const MAIL_CALL_TIMEOUT_MS = 10_000;

export type SendMailInput = {
    from: string;
    to: string;
    subject: string;
    html: string;
    /** Same key and same body: Resend replays the first response for 24 h instead of sending again. */
    idempotencyKey?: string;
};

type ResendFailure = { name: string; message: string; statusCode: number | null };

/** Keeps Resend's error name and status code, so a caller can tell a bad request from a failure worth retrying. */
function toSendError(failure: ResendFailure): Error & { statusCode: number | null } {
    return Object.assign(new Error(failure.message), { name: failure.name, statusCode: failure.statusCode });
}

@Injectable()
export class MailProvider {
    private readonly resend: Resend;
    private readonly breaker = new CircuitBreaker(async (send: () => Promise<void>) => send(), externalBreakerOptions(MAIL_CALL_TIMEOUT_MS));

    public constructor(private readonly logger: LoggerService) {
        this.resend = new Resend(process.env.RESEND_API_KEY);
    }

    public async sendMail(input: SendMailInput): Promise<void> {
        const payload = { from: input.from, to: [input.to], subject: input.subject, html: input.html };

        // The error is thrown inside the guarded call so the breaker counts a failed send.
        await this.breaker.fire(async () => {
            const { error } = input.idempotencyKey ? await this.resend.emails.send(payload, { idempotencyKey: input.idempotencyKey }) : await this.resend.emails.send(payload);

            if (error) {
                this.logger.error(`Resend send failed: name=${error.name} statusCode=${error.statusCode ?? 'none'}`);
                throw toSendError(error);
            }
        });
    }
}
