import type { AuthUser } from '../interfaces/auth-user.interface';
import { UserIdentityRepository } from '@/domains/identity/user/repositories';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { User } from '@prisma/client';

import { IdentityUnauthorizedException } from '../exceptions';

@Injectable()
export class AuthIdentityService {
    public constructor(private readonly userIdentityRepository: UserIdentityRepository) {}

    /**
     * Maps a verified token to the internal User.
     * Auth0 identities resolve only through issuer + subject; email is never used to find or link a user,
     * and an unmapped identity is rejected.
     * With `allowUnprovisioned` an unmapped Auth0 identity returns null instead (only the Provisioning endpoint).
     * A deactivated user is rejected here so HTTP and WebSocket authentication share the same rule.
     */
    public async resolveLocalUser(authUser: AuthUser, options: { allowUnprovisioned?: boolean } = {}): Promise<User | null> {
        const user = await this.findLocalUser(authUser, options.allowUnprovisioned ?? false);
        if (user && !user.isActive) {
            throw new UnauthorizedException('This account has been deleted');
        }
        return user;
    }

    private async findLocalUser(authUser: AuthUser, allowUnprovisioned: boolean): Promise<User | null> {
        if (!authUser.issuer || !authUser.subject) {
            throw new IdentityUnauthorizedException();
        }
        const user = await this.userIdentityRepository.findUserByIdentity(authUser.issuer, authUser.subject);
        if (!user && !allowUnprovisioned) {
            throw new IdentityUnauthorizedException();
        }
        return user;
    }
}
