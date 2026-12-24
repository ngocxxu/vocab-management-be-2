import { ConfigScope, Prisma } from '@prisma/client';
import { ConfigRepository } from './config.repository';

const EMBEDDING_KEY = 'ai.embedding';
const CURRENT = { serving: 'model-a', target: 'model-b' };
const NEXT = { serving: 'model-b', target: 'model-b' };

describe('ConfigRepository.compareAndSetSystemConfig', () => {
    let prisma: { config: { updateMany: jest.Mock; create: jest.Mock } };
    let repository: ConfigRepository;

    beforeEach(() => {
        prisma = { config: { updateMany: jest.fn(), create: jest.fn() } };
        repository = new ConfigRepository(prisma as never);
    });

    it('updates only the row whose value still equals the expected value', async () => {
        prisma.config.updateMany.mockResolvedValue({ count: 1 });

        await expect(repository.compareAndSetSystemConfig(EMBEDDING_KEY, CURRENT, NEXT)).resolves.toBe(true);

        expect(prisma.config.updateMany).toHaveBeenCalledWith({
            where: { scope: ConfigScope.SYSTEM, userId: null, key: EMBEDDING_KEY, isActive: true, value: { equals: CURRENT } },
            data: { value: NEXT },
        });
    });

    it('reports a lost race when the stored value no longer matches', async () => {
        prisma.config.updateMany.mockResolvedValue({ count: 0 });

        await expect(repository.compareAndSetSystemConfig(EMBEDDING_KEY, CURRENT, NEXT)).resolves.toBe(false);
    });

    it('creates the row when nothing is stored yet', async () => {
        prisma.config.create.mockResolvedValue({});

        await expect(repository.compareAndSetSystemConfig(EMBEDDING_KEY, null, NEXT)).resolves.toBe(true);

        expect(prisma.config.create).toHaveBeenCalledWith({
            data: { scope: ConfigScope.SYSTEM, userId: null, key: EMBEDDING_KEY, value: NEXT, isActive: true },
        });
        expect(prisma.config.updateMany).not.toHaveBeenCalled();
    });

    it('reports a lost race when another writer created the row first', async () => {
        prisma.config.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: '6.11.1' }));

        await expect(repository.compareAndSetSystemConfig(EMBEDDING_KEY, null, NEXT)).resolves.toBe(false);
    });

    it('rethrows any error that is not a unique violation', async () => {
        prisma.config.create.mockRejectedValue(new Error('connection lost'));

        await expect(repository.compareAndSetSystemConfig(EMBEDDING_KEY, null, NEXT)).rejects.toThrow('connection lost');
    });
});
