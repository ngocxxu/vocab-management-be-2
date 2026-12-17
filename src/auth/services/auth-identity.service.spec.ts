import type { AuthUser } from '../interfaces/auth-user.interface';
import { UserIdentityRepository } from '@/domains/identity/user/repositories';
import { UnauthorizedException } from '@nestjs/common';
import { User } from '@prisma/client';
import { IdentityUnauthorizedException } from '../exceptions';
import { AuthIdentityService } from './auth-identity.service';

const ISSUER = 'https://vocab-development.jp.auth0.com/';

describe('AuthIdentityService', () => {
    const create = (findUserByIdentity: jest.Mock = jest.fn().mockResolvedValue(null)) => {
        const identityRepository = { findUserByIdentity };
        return new AuthIdentityService(identityRepository as unknown as UserIdentityRepository);
    };

    const auth0User: AuthUser = { id: 'google-oauth2|1', email: null, roles: [], provider: 'auth0', issuer: ISSUER, subject: 'google-oauth2|1' };

    it('resolves a mapped Auth0 identity to the internal user', async () => {
        const identity = jest.fn().mockResolvedValue({ id: 'internal-1', isActive: true } as User);

        const user = await create(identity).resolveLocalUser(auth0User);

        expect(user?.id).toBe('internal-1');
        expect(identity).toHaveBeenCalledWith(ISSUER, 'google-oauth2|1');
    });

    it('rejects an unmapped Auth0 identity as not provisioned', async () => {
        await expect(create().resolveLocalUser(auth0User)).rejects.toBeInstanceOf(IdentityUnauthorizedException);
    });

    it('returns null instead of rejecting an unmapped identity when unprovisioned users are allowed', async () => {
        const user = await create().resolveLocalUser(auth0User, { allowUnprovisioned: true });

        expect(user).toBeNull();
    });

    it('never falls back to email matching for Auth0 identities', async () => {
        const identity = jest.fn().mockResolvedValue(null);

        await expect(create(identity).resolveLocalUser({ ...auth0User, email: 'owner@example.com' })).rejects.toBeInstanceOf(IdentityUnauthorizedException);

        expect(identity).toHaveBeenCalledWith(ISSUER, 'google-oauth2|1');
    });

    it('rejects a deactivated user resolved through an Auth0 identity', async () => {
        const inactive = jest.fn().mockResolvedValue({ id: 'u', isActive: false } as User);

        await expect(create(inactive).resolveLocalUser(auth0User)).rejects.toBeInstanceOf(UnauthorizedException);
    });
});
