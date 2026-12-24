import { VocabBadRequestException } from '../exceptions';
import { VocabService } from './vocab.service';

// Only the update path is exercised: the raw subjectIds of a text target must be checked against the user's subjects.
const unused = {} as never;

const existingVocab = { id: 'v1', userId: 'u1', textSource: 'apple', sourceLanguageCode: 'en', targetLanguageCode: 'vi', languageFolderId: 'f1' };

describe('VocabService.update with text target subjects', () => {
    let repository: {
        findById: jest.Mock;
        update: jest.Mock;
        clearListCaches: jest.Mock;
    };
    let subjectService: { findByIds: jest.Mock };
    let service: VocabService;

    beforeEach(() => {
        repository = {
            findById: jest.fn().mockResolvedValue(existingVocab),
            update: jest.fn().mockResolvedValue(existingVocab),
            clearListCaches: jest.fn().mockResolvedValue(undefined),
        };
        subjectService = { findByIds: jest.fn().mockResolvedValue([]) };
        service = new VocabService(repository as never, subjectService as never, unused, unused, unused, unused, unused, unused, unused, unused, unused);
        jest.spyOn(service as never, 'buildResponse' as never).mockResolvedValue({ id: 'v1' } as never);
    });

    test('refuses a text target that links a subject of another user, and keeps the word', async () => {
        // Arrange: the subject exists, but the owner lookup does not return it
        subjectService.findByIds.mockResolvedValue([]);

        // Act + Assert
        await expect(service.update('v1', { textTargets: [{ subjectIds: ['s-foreign'] }] }, 'u1')).rejects.toBeInstanceOf(VocabBadRequestException);
        expect(subjectService.findByIds).toHaveBeenCalledWith(['s-foreign'], 'u1');
        expect(repository.update).not.toHaveBeenCalled();
    });

    test('accepts a text target whose subjects belong to the user', async () => {
        // Arrange
        subjectService.findByIds.mockResolvedValue([{ id: 's-own' }]);

        // Act
        await service.update('v1', { textTargets: [{ subjectIds: ['s-own'] }] }, 'u1');

        // Assert
        expect(repository.update).toHaveBeenCalledTimes(1);
    });
});
