import type { CreateTextTargetStandaloneInput } from '../dto/create-text-target-standalone.input';
import type { UpdateTextTargetInput } from '../dto/update-text-target.input';
import type { VocabRepository } from '../repositories/vocab.repository';
import type { SubjectService } from '@/domains/catalog/subject/services/subject.service';
import { VocabBadRequestException } from '../exceptions';
import { VocabTextTargetService } from './vocab-text-target.service';

const OWN_SUBJECT = 's-own';
const OTHER_SUBJECT = 's-other';

const textTargetRow = () => ({
    id: 'tt-1',
    vocabId: 'v1',
    wordTypeId: null,
    textTarget: 'manzana',
    grammar: null,
    explanationSource: null,
    explanationTarget: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    wordType: null,
    vocabExamples: [],
    textTargetSubjects: [],
});

/** `ownedSubjectIds` are the only subjects the owner lookup returns, as the real query filters by user. */
function createFakes(ownedSubjectIds: string[]) {
    const repository = {
        findById: jest.fn().mockResolvedValue({ id: 'v1', userId: 'u1' }),
        findTextTargetById: jest.fn().mockResolvedValue(textTargetRow()),
        createTextTarget: jest.fn().mockResolvedValue(textTargetRow()),
        updateTextTarget: jest.fn().mockResolvedValue(textTargetRow()),
    };
    const subjectService = {
        findByIds: jest.fn((ids: string[]) => ids.filter((id) => ownedSubjectIds.includes(id)).map((id) => ({ id }))),
    };
    const service = new VocabTextTargetService(repository as unknown as VocabRepository, subjectService as unknown as SubjectService);

    return { service, repository, subjectService };
}

const standaloneInput = (overrides: Partial<CreateTextTargetStandaloneInput> = {}): CreateTextTargetStandaloneInput =>
    ({ textTarget: 'manzana', ...overrides }) as CreateTextTargetStandaloneInput;

describe('VocabTextTargetService subject ownership', () => {
    it('create refuses a subject of another user and writes no text target', async () => {
        const { service, repository, subjectService } = createFakes([OWN_SUBJECT]);

        await expect(service.create('v1', 'u1', standaloneInput({ subjectIds: [OWN_SUBJECT, OTHER_SUBJECT] }))).rejects.toBeInstanceOf(VocabBadRequestException);

        expect(subjectService.findByIds).toHaveBeenCalledWith([OWN_SUBJECT, OTHER_SUBJECT], 'u1');
        expect(repository.createTextTarget).not.toHaveBeenCalled();
    });

    it('update refuses a subject of another user and leaves the text target unchanged', async () => {
        const { service, repository } = createFakes([OWN_SUBJECT]);

        await expect(service.update('v1', 'tt-1', 'u1', { subjectIds: [OTHER_SUBJECT] } as UpdateTextTargetInput)).rejects.toBeInstanceOf(VocabBadRequestException);

        expect(repository.updateTextTarget).not.toHaveBeenCalled();
    });

    it('create accepts a subject that belongs to the user', async () => {
        const { service, repository } = createFakes([OWN_SUBJECT]);

        await service.create('v1', 'u1', standaloneInput({ subjectIds: [OWN_SUBJECT] }));

        expect(repository.createTextTarget).toHaveBeenCalledTimes(1);
    });

    it('create accepts a repeated subject id of the user, and checks it once', async () => {
        const { service, repository, subjectService } = createFakes([OWN_SUBJECT]);

        await service.create('v1', 'u1', standaloneInput({ subjectIds: [OWN_SUBJECT, OWN_SUBJECT] }));

        expect(subjectService.findByIds).toHaveBeenCalledWith([OWN_SUBJECT], 'u1');
        expect(repository.createTextTarget).toHaveBeenCalledTimes(1);
    });
});
