import { constantTimeEquals } from '@/shared/utils/timing-safe-equal.util';
import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

@Injectable()
export class HealthGuard implements CanActivate {
    public canActivate(context: ExecutionContext): boolean {
        // Fail closed: an unset or empty HEALTH_TOKEN must never match a header such as "Bearer undefined".
        const expected = process.env.HEALTH_TOKEN;
        if (!expected) {
            return false;
        }

        const request = context.switchToHttp().getRequest<Request>();
        const authorization = request.headers.authorization;

        return authorization !== undefined && constantTimeEquals(authorization, `Bearer ${expected}`);
    }
}
