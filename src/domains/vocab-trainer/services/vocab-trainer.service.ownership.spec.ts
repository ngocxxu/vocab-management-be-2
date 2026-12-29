import type { UpdateVocabTrainerInput, VocabTrainerInput } from '../dto';
import type { VocabTrainerRepository } from '../repositories';
import { QuestionType, TrainerMode, TrainerStatus, VocabTrainer } from '@prisma/client';
import { VocabTrainerBadRequestException } from '../exceptions';
import { VocabTrainerService } from './vocab-trainer.service';

const OWN_VOCAB = 'v-own';
const FOREIGN_VOCAB = 'v-foreign';

function trainerRow(overrides: Partial<VocabTrainer> = {}): VocabTrainer {
    return {
        id: 't1',
        name: 'Week 1',
        status: TrainerStatus.PENDING,
        questionType: QuestionType.MULTIPLE_CHOICE,
        mode: TrainerMode.CLASSIC,
        userId: 'u1',
        countTime: 0,
        setCountTime: 0,
        reminderTime: 0,
        reminderDisabled: false,
        reminderRepeat: 0,
        reminderLastRemind: new Date('2026-11-01T00:00:00.000Z'),
        vocabAssignments: [],
        results: [],
        attempt: null,
        ...overrides,
    } as unknown as VocabTrainer;
}

function createFakes(ownedCount: number) {
    const repo = {
        countOwnedVocabs: jest.fn().mockResolvedValue(ownedCount),
        create: jest.fn().mockResolvedValue(trainerRow()),
        findById: jest.fn().mockResolvedValue(trainerRow()),
        inTransaction: jest.fn().mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({})),
        replaceVocabTrainerWordAssignments: jest.fn().mockResolvedValue(trainerRow()),
        updateVocabTrainerFields: jest.fn().mockResolvedValue(trainerRow()),
    };
    const service = new VocabTrainerService(
        repo as unknown as VocabTrainerRepository,
        { getActiveJobForTrainer: jest.fn().mockResolvedValue(null) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
    );

    return { service, repo };
}

const classicInput = (overrides: Partial<VocabTrainerInput> = {}): VocabTrainerInput =>
    ({ name: 'Week 1', mode: TrainerMode.CLASSIC, questionType: QuestionType.MULTIPLE_CHOICE, ...overrides }) as VocabTrainerInput;

const updateInput = (vocabAssignmentIds: string[]): UpdateVocabTrainerInput => ({ vocabAssignmentIds }) as UpdateVocabTrainerInput;

describe('VocabTrainerService: a trainer links only its owner vocabs', () => {
    it('refuses a create that links a vocab of another user, and writes nothing', async () => {
        const { service, repo } = createFakes(1);

        await expect(service.create(classicInput({ vocabAssignmentIds: [OWN_VOCAB, FOREIGN_VOCAB] }), 'u1')).rejects.toThrow(VocabTrainerBadRequestException);

        expect(repo.countOwnedVocabs).toHaveBeenCalledWith([OWN_VOCAB, FOREIGN_VOCAB], 'u1');
        expect(repo.create).not.toHaveBeenCalled();
    });

    it('refuses an update that links a vocab of another user, and opens no transaction', async () => {
        const { service, repo } = createFakes(1);

        await expect(service.update('t1', updateInput([OWN_VOCAB, FOREIGN_VOCAB]), 'u1')).rejects.toThrow(VocabTrainerBadRequestException);

        expect(repo.countOwnedVocabs).toHaveBeenCalledWith([OWN_VOCAB, FOREIGN_VOCAB], 'u1');
        expect(repo.inTransaction).not.toHaveBeenCalled();
        expect(repo.replaceVocabTrainerWordAssignments).not.toHaveBeenCalled();
    });

    it('accepts an update whose vocabs all belong to the owner, even when one id is listed twice', async () => {
        const { service } = createFakes(1);

        await expect(service.update('t1', updateInput([OWN_VOCAB, OWN_VOCAB]), 'u1')).resolves.toBeDefined();
    });
});
