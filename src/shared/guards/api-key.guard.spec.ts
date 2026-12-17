import { ApiKeyUnauthorizedException } from '@/domains/identity/api-key/exceptions';
import type { ApiKeyService } from '@/domains/identity/api-key/services';
import type { PrismaService } from '@/shared/services/prisma.service';
import type { ExecutionContext } from '@nestjs/common';
import type { User } from '@prisma/client';
import { ApiKeyGuard, RequestWithApiKey } from './api-key.guard';

const makeOwner = (isActive: boolean): User => ({ id: 'u-owner', isActive }) as User;

const setup = (owner: User | null) => {
    const apiKeyService = { authenticate: jest.fn().mockResolvedValue({ id: 'k-1', userId: 'u-owner' }) };
    const prismaService = { user: { findUnique: jest.fn().mockResolvedValue(owner) } };
    const guard = new ApiKeyGuard(apiKeyService as unknown as ApiKeyService, prismaService as unknown as PrismaService);
    const request = { headers: { 'x-api-key': 'raw-key' } } as unknown as RequestWithApiKey;
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context };
};

describe('ApiKeyGuard', () => {
    it('lets a request through when the key owner is active, and exposes the owner as currentUser', async () => {
        const owner = makeOwner(true);
        const { guard, request, context } = setup(owner);

        await expect(guard.canActivate(context)).resolves.toBe(true);

        expect(request.currentUser).toBe(owner);
    });

    it('rejects a key whose owner has been deactivated, and exposes no currentUser', async () => {
        const { guard, request, context } = setup(makeOwner(false));

        await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ApiKeyUnauthorizedException);

        expect(request.currentUser).toBeUndefined();
    });

    it('rejects a key whose owner row no longer exists', async () => {
        const { guard, request, context } = setup(null);

        await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ApiKeyUnauthorizedException);

        expect(request.currentUser).toBeUndefined();
    });
});
