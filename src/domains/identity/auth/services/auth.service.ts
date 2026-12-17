import type { AuthUser } from '@/auth';
import { LoggerService } from '@/shared/services/logger.service';
import { Injectable } from '@nestjs/common';
import { Prisma, User, UserRole } from '@prisma/client';
import { UserIdentityRepository, UserRepository } from '../../user/repositories';
import { AuthConflictException, AuthForbiddenException } from '../exceptions';

@Injectable()
export class AuthService {
    public constructor(
        private readonly userRepository: UserRepository,
        private readonly logger: LoggerService,
        private readonly userIdentityRepository: UserIdentityRepository,
    ) {}

    /**
     * Provisioning: maps a verified Auth0 login to a User, creating the User and its Identity together on the first call.
     * Idempotent, and safe under concurrent first calls. The email is only ever used to detect a collision, never to link:
     * an email that already belongs to another User is refused with `account_link_required` and an admin links it by hand.
     */
    public async syncAuth0User(authUser: AuthUser): Promise<User> {
        const { issuer, subject } = authUser;
        if (authUser.provider !== 'auth0' || !issuer || !subject) {
            throw new AuthForbiddenException('auth0_identity_required');
        }

        const existing = await this.userIdentityRepository.findUserByIdentity(issuer, subject);
        if (existing) {
            return existing;
        }

        if (!authUser.email || !authUser.emailVerified) {
            throw new AuthForbiddenException('email_not_verified');
        }
        const email = authUser.email.trim().toLowerCase();

        if (await this.userRepository.findByEmailIgnoreCase(email)) {
            throw new AuthConflictException('account_link_required');
        }

        try {
            const created = await this.userRepository.create({
                email,
                firstName: authUser.profile?.firstName ?? email.split('@')[0],
                lastName: authUser.profile?.lastName ?? '',
                avatar: authUser.profile?.avatar ?? null,
                role: UserRole.GUEST,
                isActive: true,
                emailConfirmed: true,
                identities: { create: { issuer, subject } },
            });
            this.logger.info(`Provisioned user ${created.id} for an Auth0 identity`);
            return created;
        } catch (error: unknown) {
            if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
                throw error;
            }
            // Lost a race. If the winner created this same identity, return its User; otherwise the email is someone else's.
            const winner = await this.userIdentityRepository.findUserByIdentity(issuer, subject);
            if (winner) {
                return winner;
            }
            throw new AuthConflictException('account_link_required');
        }
    }
}
