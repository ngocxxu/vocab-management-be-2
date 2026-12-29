import type { UserRepository } from '../repositories';
import type { Auth0ManagementService } from '@/domains/identity/auth0-management';
import type { ConfigService } from '@nestjs/config';
import { User, UserRole } from '@prisma/client';
import { UserInput } from '../dto';
import { UserBadRequestException, UserNotFoundInDatabaseException } from '../exceptions';
import { UserService } from './user.service';

const ISSUER = 'https://t.auth0.com/';

const makeUser = (overrides: Partial<User> = {}): User =>
    ({
        id: 'u-1',
        email: 'user@example.com',
        phone: null,
        firstName: 'Una',
        lastName: 'User',
        avatar: null,
        role: UserRole.MEMBER,
        isActive: true,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        ...overrides,
    }) as User;

const setup = () => {
    const userRepository = {
        findById: jest.fn().mockResolvedValue(makeUser()),
        update: jest.fn().mockImplementation(async (id: string, data: Partial<User>) => Promise.resolve(makeUser({ ...data, id }))),
    };
    const auth0 = { deleteIdentities: jest.fn().mockResolvedValue(undefined) };
    const configService = { get: (key: string) => (key === 'auth0.issuer' ? ISSUER : undefined) };
    const service = new UserService(userRepository as unknown as UserRepository, auth0 as unknown as Auth0ManagementService, configService as unknown as ConfigService);
    return { service, userRepository, auth0 };
};

describe('UserService.deleteSelf', () => {
    it('deactivates the account and deletes its API keys in the same update', async () => {
        const { service, userRepository } = setup();

        await service.deleteSelf('u-1');

        expect(userRepository.update).toHaveBeenCalledWith('u-1', { isActive: false, apiKeys: { deleteMany: {} } });
    });
});

describe('UserService.update', () => {
    const input = (overrides: Partial<UserInput> = {}) => ({ id: 'u-1', ...overrides }) as UserInput;

    it('refuses an email change: the email is managed by Auth0', async () => {
        const { service, userRepository } = setup();

        await expect(service.update(input({ email: 'someone.else@example.com' }))).rejects.toBeInstanceOf(UserBadRequestException);

        expect(userRepository.update).not.toHaveBeenCalled();
    });

    it('updates profile fields and accepts an unchanged email', async () => {
        const { service, userRepository, auth0 } = setup();

        await service.update(input({ email: 'user@example.com', firstName: 'Una-Marie' }));

        expect(userRepository.update).toHaveBeenCalledWith('u-1', expect.objectContaining({ firstName: 'Una-Marie' }));
        expect(auth0.deleteIdentities).not.toHaveBeenCalled();
    });

    it('deactivating through update also deletes the API keys', async () => {
        const { service, userRepository } = setup();

        await service.update(input({ isActive: false }));

        expect(userRepository.update).toHaveBeenCalledWith('u-1', expect.objectContaining({ isActive: false, apiKeys: { deleteMany: {} } }));
    });

    it('an update without isActive touches neither the active flag nor the API keys', async () => {
        const { service, userRepository } = setup();

        await service.update(input({ firstName: 'Una-Marie' }));

        const [, data] = userRepository.update.mock.calls[0] as [string, Record<string, unknown>];
        expect(data).not.toHaveProperty('isActive');
        expect(data).not.toHaveProperty('apiKeys');
    });
});

describe('UserService.updateLocale', () => {
    it('saves the chosen locale on the signed-in user', async () => {
        const { service, userRepository } = setup();

        const result = await service.updateLocale('u-1', 'vi');

        expect(userRepository.update).toHaveBeenCalledWith('u-1', { locale: 'vi' });
        expect(result.locale).toBe('vi');
    });

    it('throws when the user is not in the database', async () => {
        const { service, userRepository } = setup();
        userRepository.findById.mockResolvedValueOnce(null);

        await expect(service.updateLocale('missing', 'en')).rejects.toThrow(UserNotFoundInDatabaseException);
        expect(userRepository.update).not.toHaveBeenCalled();
    });
});
