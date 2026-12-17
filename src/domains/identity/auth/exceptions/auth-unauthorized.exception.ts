import { UnauthorizedException } from '@nestjs/common';

export type AuthUnauthorizedCode = 'user_not_found';

const MESSAGES: Record<AuthUnauthorizedCode, string> = {
    user_not_found: 'User not found',
};

export class AuthUnauthorizedException extends UnauthorizedException {
    public readonly code: AuthUnauthorizedCode;

    public constructor(code: AuthUnauthorizedCode) {
        super(MESSAGES[code]);
        this.code = code;
    }
}
