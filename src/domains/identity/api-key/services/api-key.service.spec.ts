import { LanguageFolderNotFoundException } from '@/domains/catalog/language-folder/exceptions';
import { ApiKeyScope } from '@prisma/client';
import { ApiKeyForbiddenException, ApiKeyNotFoundException, ApiKeyUnauthorizedException } from '../exceptions';
import { ApiKeyRepository, ApiKeyWithFolder } from '../repositories';
import { hashApiKey } from '../utils';
import { ApiKeyService } from './api-key.service';

function createStoredKey(overrides: Partial<ApiKeyWithFolder> = {}): ApiKeyWithFolder {
    return {
        id: 'key-1',
        name: 'Test key',
        userId: 'user-1',
        scopes: [ApiKeyScope.QUICK_ADD_VOCAB],
        languageFolderId: null,
        languageFolder: null,
        lastUsedAt: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        keyHash: 'hash',
        ...overrides,
    } as unknown as ApiKeyWithFolder;
}

describe('ApiKeyService', () => {
    let apiKeyRepository: {
        findAllByUserId: jest.Mock;
        findById: jest.Mock;
        findByKeyHash: jest.Mock;
        create: jest.Mock;
        delete: jest.Mock;
        touchLastUsedAt: jest.Mock;
    };
    let languageFolderRepository: { findById: jest.Mock };
    let service: ApiKeyService;

    beforeEach(() => {
        apiKeyRepository = {
            findAllByUserId: jest.fn(),
            findById: jest.fn(),
            findByKeyHash: jest.fn(),
            create: jest.fn(),
            delete: jest.fn().mockResolvedValue(undefined),
            touchLastUsedAt: jest.fn().mockResolvedValue(undefined),
        };
        languageFolderRepository = { findById: jest.fn() };
        service = new ApiKeyService(apiKeyRepository as unknown as ApiKeyRepository, languageFolderRepository as unknown as never);
    });

    describe('authenticate', () => {
        it('rejects an unknown raw key without touching last-used time', async () => {
            // Arrange
            apiKeyRepository.findByKeyHash.mockResolvedValue(null);

            // Act / Assert
            await expect(service.authenticate('raw-key', ApiKeyScope.QUICK_ADD_VOCAB)).rejects.toThrow(ApiKeyUnauthorizedException);
            expect(apiKeyRepository.touchLastUsedAt).not.toHaveBeenCalled();
        });

        it('looks the key up by its hash, never by the raw value', async () => {
            // Arrange
            apiKeyRepository.findByKeyHash.mockResolvedValue(createStoredKey());

            // Act
            await service.authenticate('raw-key', ApiKeyScope.QUICK_ADD_VOCAB);

            // Assert
            expect(apiKeyRepository.findByKeyHash).toHaveBeenCalledWith(hashApiKey('raw-key'));
        });

        it('rejects a key that lacks the required scope without touching last-used time', async () => {
            // Arrange
            apiKeyRepository.findByKeyHash.mockResolvedValue(createStoredKey({ scopes: [] } as Partial<ApiKeyWithFolder>));

            // Act / Assert
            await expect(service.authenticate('raw-key', ApiKeyScope.QUICK_ADD_VOCAB)).rejects.toThrow(ApiKeyForbiddenException);
            expect(apiKeyRepository.touchLastUsedAt).not.toHaveBeenCalled();
        });

        it('returns the key and records last-used time when the key and scope are valid', async () => {
            // Arrange
            const storedKey = createStoredKey({ scopes: [ApiKeyScope.QUICK_ADD_VOCAB] } as Partial<ApiKeyWithFolder>);
            apiKeyRepository.findByKeyHash.mockResolvedValue(storedKey);

            // Act
            const result = await service.authenticate('raw-key', ApiKeyScope.QUICK_ADD_VOCAB);

            // Assert
            expect(result).toBe(storedKey);
            expect(apiKeyRepository.touchLastUsedAt).toHaveBeenCalledWith('key-1');
        });
    });

    describe('create', () => {
        it('rejects a language folder that the user does not own, and creates nothing', async () => {
            // Arrange
            languageFolderRepository.findById.mockResolvedValue(null);
            const input = { name: 'Key', scopes: [ApiKeyScope.QUICK_ADD_VOCAB], languageFolderId: 'folder-x' };

            // Act / Assert
            await expect(service.create(input as never, 'user-1')).rejects.toThrow(LanguageFolderNotFoundException);
            expect(apiKeyRepository.create).not.toHaveBeenCalled();
        });

        it('skips the folder check when no folder is given and returns the raw key once', async () => {
            // Arrange
            apiKeyRepository.create.mockResolvedValue(createStoredKey());
            const input = { name: 'Key', scopes: [ApiKeyScope.QUICK_ADD_VOCAB] };

            // Act
            const result = await service.create(input as never, 'user-1');

            // Assert
            expect(languageFolderRepository.findById).not.toHaveBeenCalled();
            expect(apiKeyRepository.create).toHaveBeenCalledTimes(1);
            expect(result).toBeDefined();
        });
    });

    describe('delete', () => {
        it('throws not-found for a key the user does not own, and deletes nothing', async () => {
            // Arrange
            apiKeyRepository.findById.mockResolvedValue(null);

            // Act / Assert
            await expect(service.delete('key-9', 'user-1')).rejects.toThrow(ApiKeyNotFoundException);
            expect(apiKeyRepository.delete).not.toHaveBeenCalled();
        });

        it('deletes an owned key by id', async () => {
            // Arrange
            apiKeyRepository.findById.mockResolvedValue(createStoredKey());

            // Act
            await service.delete('key-1', 'user-1');

            // Assert
            expect(apiKeyRepository.delete).toHaveBeenCalledWith('key-1');
        });
    });
});
