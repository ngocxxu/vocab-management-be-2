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
