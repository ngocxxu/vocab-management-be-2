import { ConfigBadRequestException } from '../exceptions';
import { ConfigService } from './config.service';

const repository = { findSystemConfigs: jest.fn() };

describe('ConfigService.getSystemConfigs', () => {
    let service: ConfigService;

    beforeEach(() => {
        jest.clearAllMocks();
        service = new ConfigService(repository as never);
    });

    it('returns the stored value for set keys and null for unset keys', async () => {
        repository.findSystemConfigs.mockResolvedValue([{ key: 'ai.model', value: 'gpt-x' }]);

        const result = await service.getSystemConfigs('ai.model,ai.provider');

        expect(result).toEqual({ 'ai.model': 'gpt-x', 'ai.provider': null });
        expect(repository.findSystemConfigs).toHaveBeenCalledWith(['ai.model', 'ai.provider']);
    });

    it('drops blank and duplicate keys before the query', async () => {
        repository.findSystemConfigs.mockResolvedValue([]);

        await service.getSystemConfigs(' ai.model , ,ai.model');

        expect(repository.findSystemConfigs).toHaveBeenCalledWith(['ai.model']);
    });

    it('rejects a missing or empty keys parameter', async () => {
        await expect(service.getSystemConfigs(undefined)).rejects.toBeInstanceOf(ConfigBadRequestException);
        await expect(service.getSystemConfigs(' , ')).rejects.toBeInstanceOf(ConfigBadRequestException);
    });

    it('rejects more than 20 keys', async () => {
        const keys = Array.from({ length: 21 }, (_, index) => `key.${index}`).join(',');

        await expect(service.getSystemConfigs(keys)).rejects.toBeInstanceOf(ConfigBadRequestException);
        expect(repository.findSystemConfigs).not.toHaveBeenCalled();
    });
});

describe('ConfigService system-only AI keys', () => {
    const repo = { findConfig: jest.fn().mockResolvedValue(null), upsertUserConfig: jest.fn() };
    const service = new ConfigService(repo as never);

    it('refuses to write an AI key as a user config', async () => {
        await expect(service.setUserConfig('user-1', 'ai.model', 'expensive')).rejects.toBeInstanceOf(ConfigBadRequestException);
        expect(repo.upsertUserConfig).not.toHaveBeenCalled();
    });

    it('ignores user rows for AI keys but not for other keys', async () => {
        await service.getConfig('user-1', 'ai.provider');
        await service.getConfig('user-1', 'srs.timezone');

        expect(repo.findConfig.mock.calls).toEqual([
            [null, 'ai.provider'],
            ['user-1', 'srs.timezone'],
        ]);
    });
});

describe('ConfigService embedding state key', () => {
    const EMBEDDING_KEY = 'ai.embedding';
    const repo = {
        upsertSystemConfig: jest.fn(),
        findSystemConfigForUpdate: jest.fn(),
        compareAndSetSystemConfig: jest.fn(),
    };
    const service = new ConfigService(repo as never);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('refuses a generic write to the embedding state key', async () => {
        await expect(service.setSystemConfig(EMBEDDING_KEY, { serving: 'a', target: 'a' })).rejects.toBeInstanceOf(ConfigBadRequestException);
        expect(repo.upsertSystemConfig).not.toHaveBeenCalled();
    });

    it('refuses a generic delete of the embedding state key', async () => {
        await expect(service.deleteSystemConfig(EMBEDDING_KEY)).rejects.toBeInstanceOf(ConfigBadRequestException);
        expect(repo.findSystemConfigForUpdate).not.toHaveBeenCalled();
    });

    it('keeps the generic write for other system keys', async () => {
        repo.upsertSystemConfig.mockResolvedValue({
            id: 'c1',
            scope: 'SYSTEM',
            userId: null,
            key: 'ai.model',
            value: 'x',
            isActive: true,
            createdAt: new Date(0),
            updatedAt: new Date(0),
        });

        await service.setSystemConfig('ai.model', 'x');

        expect(repo.upsertSystemConfig).toHaveBeenCalledWith('ai.model', 'x');
    });

    it('passes a compare-and-set through to the repository and returns its answer', async () => {
        repo.compareAndSetSystemConfig.mockResolvedValue(false);
        const expected = { serving: 'a', target: 'b' };
        const next = { serving: 'b', target: 'b' };

        await expect(service.compareAndSetSystemConfig(EMBEDDING_KEY, expected, next)).resolves.toBe(false);
        expect(repo.compareAndSetSystemConfig).toHaveBeenCalledWith(EMBEDDING_KEY, expected, next);
    });
});
