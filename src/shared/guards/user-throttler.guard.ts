import { Injectable, ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ThrottlerLimitDetail } from '@nestjs/throttler/dist/throttler.guard.interface';

interface RequestWithUser extends Record<string, unknown> {
    authUser?: { id: string };
    ip?: string;
}

function isString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
    protected async getTracker(req: Record<string, unknown>): Promise<string> {
        const request = req as RequestWithUser;
        const authId = request.authUser?.id;
        if (isString(authId)) {
            return Promise.resolve(`user-${authId}`);
        }

        const ip = request.ip;
        if (isString(ip)) {
            return Promise.resolve(ip);
        }

        return Promise.resolve('unknown');
    }

    protected async throwThrottlingException(context: ExecutionContext, throttlerLimitDetail: ThrottlerLimitDetail): Promise<void> {
        await super.throwThrottlingException(context, throttlerLimitDetail);
    }
}
