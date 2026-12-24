import type { EmbeddingModelAdminService, EmbeddingModelStatus } from '../services/embedding-model-admin.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateEmbeddingModelInput } from '../dto/update-embedding-model.input';
import { EmbeddingModelController } from './embedding-model.controller';

const INFO = { key: 'gemini-embedding-001-768', provider: 'gemini', model: 'gemini-embedding-001', dimensions: 768 };
const STATUS: EmbeddingModelStatus = {
    serving: INFO,
    target: INFO,
    isBuilding: false,
    progress: null,
    models: [INFO],
};

describe('EmbeddingModelController', () => {
    let adminService: { getStatus: jest.Mock; setTarget: jest.Mock };
    let controller: EmbeddingModelController;

    beforeEach(() => {
        adminService = {
            getStatus: jest.fn().mockResolvedValue(STATUS),
            setTarget: jest.fn().mockResolvedValue(STATUS),
        };
        controller = new EmbeddingModelController(adminService as unknown as EmbeddingModelAdminService);
    });

    it('returns the embedding model status from the admin service', async () => {
        // Act
        const result = await controller.getStatus();

        // Assert
        expect(adminService.getStatus).toHaveBeenCalledTimes(1);
        expect(result).toEqual(STATUS);
    });

    it('sets the target model named in the request body', async () => {
        // Arrange
        const body = { target: 'other-model-1024' } as UpdateEmbeddingModelInput;

        // Act
        await controller.setTarget(body);

        // Assert
        expect(adminService.setTarget).toHaveBeenCalledWith('other-model-1024');
    });

    it('rejects an empty target in the request body', async () => {
        // Arrange
        const body = plainToInstance(UpdateEmbeddingModelInput, { target: '' });

        // Act
        const errors = await validate(body);

        // Assert
        expect(errors.length).toBeGreaterThan(0);
    });
});
