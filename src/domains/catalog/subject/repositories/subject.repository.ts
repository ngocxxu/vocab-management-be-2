import { BaseRepository } from '@/database';
import { PrismaService } from '@/shared';
import { LoggerService } from '@/shared/services/logger.service';
import { RedisService } from '@/shared/services/redis.service';
import { describeError } from '@/shared/utils/error-description.util';
import { RedisPrefix } from '@/shared/utils/redis-key.util';
import { Injectable } from '@nestjs/common';
import { Prisma, Subject } from '@prisma/client';
import { SubjectInUseException } from '../exceptions';

@Injectable()
export class SubjectRepository extends BaseRepository {
    public constructor(
        prismaService: PrismaService,
        private readonly redisService: RedisService,
        private readonly logger: LoggerService,
    ) {
        super(prismaService);
    }

    public async findByUserId(userId: string): Promise<Subject[]> {
        const cached = await this.redisService.jsonGet<Subject[]>(RedisPrefix.SUBJECT, `userId:${userId}`);
        if (cached) {
            return cached;
        }

        const subjects = await this.prisma.subject.findMany({
            orderBy: {
                order: 'asc',
            },
            where: {
                userId,
            },
        });

        await this.redisService.jsonSet(RedisPrefix.SUBJECT, `userId:${userId}`, subjects);

        return subjects;
    }

    public async findById(id: string, userId?: string): Promise<Subject | null> {
        const cached = await this.redisService.jsonGet<Subject>(RedisPrefix.SUBJECT, `id:${id}`);
        if (cached) {
            if (userId && cached.userId !== userId) {
                return null;
            }
            return cached;
        }

        const where: { id: string; userId?: string } = { id };
        if (userId) {
            where.userId = userId;
        }

        const subject = await this.prisma.subject.findFirst({
            where,
        });

        if (subject) {
            try {
                await this.redisService.jsonSet(RedisPrefix.SUBJECT, `id:${id}`, subject);
            } catch (error) {
                if (error instanceof Error && error.message.includes('wrong Redis type')) {
                    await this.redisService.del(RedisPrefix.SUBJECT, `id:${id}`);
                    await this.redisService.jsonSet(RedisPrefix.SUBJECT, `id:${id}`, subject);
                } else {
                    throw error;
                }
            }
        }

        return subject;
    }

    public async findLastOrder(userId: string): Promise<Subject | null> {
        return this.prisma.subject.findFirst({
            where: { userId },
            orderBy: { order: 'desc' },
        });
    }

    public async findByNamesInsensitive(names: string[], userId: string): Promise<Subject[]> {
        const lower = names.map((n) => n.toLowerCase());
        return this.prisma.$queryRaw<Subject[]>`
            SELECT * FROM "subject"
            WHERE "user_id" = ${userId}
              AND LOWER("name") = ANY(${lower}::text[])
        `;
    }

    public async upsertByName(data: { name: string; userId: string; order: number }, tx?: Prisma.TransactionClient): Promise<Subject> {
        const client = this.client(tx);

        const existing = await client.subject.findFirst({
            where: {
                userId: data.userId,
                name: { equals: data.name, mode: 'insensitive' },
            },
        });

        if (existing) {
            return existing;
        }

        try {
            const created = await client.subject.create({ data });
            await this.redisService.del(RedisPrefix.SUBJECT, `userId:${data.userId}`);
            return created;
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                const race = await client.subject.findFirst({
                    where: {
                        userId: data.userId,
                        name: { equals: data.name, mode: 'insensitive' },
                    },
                });
                if (race) return race;
            }
            throw error;
        }
    }

    public async findByIds(ids: string[], userId: string): Promise<Subject[]> {
        return this.prisma.subject.findMany({
            where: {
                id: { in: ids },
                userId,
            },
        });
    }

    public async findByIdsOrdered(ids: string[], userId: string): Promise<Subject[]> {
        return this.prisma.subject.findMany({
            where: {
                id: { in: ids },
                userId,
            },
            orderBy: {
                order: 'asc',
            },
        });
    }

    public async findIdsByUserId(userId: string): Promise<{ id: string }[]> {
        return this.prisma.subject.findMany({
            where: { userId },
            select: { id: true },
        });
    }

    public async create(data: { name: string; order: number; userId: string }): Promise<Subject> {
        const subject = await this.prisma.subject.create({
            data,
        });

        try {
            await this.redisService.jsonSet(RedisPrefix.SUBJECT, `id:${subject.id}`, subject);
        } catch (error) {
            if (error instanceof Error && error.message.includes('wrong Redis type')) {
                await this.redisService.del(RedisPrefix.SUBJECT, `id:${subject.id}`);
                await this.redisService.jsonSet(RedisPrefix.SUBJECT, `id:${subject.id}`, subject);
            } else {
                throw error;
            }
        }

        if (subject.userId) {
            await this.redisService.del(RedisPrefix.SUBJECT, `userId:${subject.userId}`);
        }

        return subject;
    }

    public async update(id: string, data: Prisma.SubjectUpdateInput): Promise<Subject> {
        const subject = await this.prisma.subject.update({
            where: { id },
            data,
        });

        try {
            await this.redisService.jsonSet(RedisPrefix.SUBJECT, `id:${id}`, subject);
        } catch (error) {
            if (error instanceof Error && error.message.includes('wrong Redis type')) {
                await this.redisService.del(RedisPrefix.SUBJECT, `id:${id}`);
                await this.redisService.jsonSet(RedisPrefix.SUBJECT, `id:${id}`, subject);
            } else {
                throw error;
            }
        }

        if (subject.userId) {
            await this.redisService.del(RedisPrefix.SUBJECT, `userId:${subject.userId}`);
        }

        return subject;
    }

    public async updateMany(updates: Array<{ id: string; data: Prisma.SubjectUpdateInput }>): Promise<void> {
        await Promise.all(
            updates.map(async (update) =>
                this.prisma.subject.update({
                    where: { id: update.id },
                    data: update.data,
                }),
            ),
        );
    }

    public async updateManyInTransaction(updates: Array<{ id: string; data: Prisma.SubjectUpdateInput }>): Promise<void> {
        await this.runInTransaction(async (tx) => {
            await Promise.all(
                updates.map(async (update) =>
                    tx.subject.update({
                        where: { id: update.id },
                        data: update.data,
                    }),
                ),
            );
        });
    }

    public async delete(id: string, userId?: string): Promise<Subject> {
        const where: { id: string; userId?: string } = { id };
        if (userId) {
            where.userId = userId;
        }

        const subject = await this.prisma.subject.delete({
            where,
        });

        await this.redisService.del(RedisPrefix.SUBJECT, `id:${id}`);
        if (subject.userId) {
            await this.redisService.del(RedisPrefix.SUBJECT, `userId:${subject.userId}`);
        }

        return subject;
    }

    public async countByUserId(userId: string): Promise<number> {
        return this.prisma.subject.count({ where: { userId } });
    }

    public async clearUserCache(userId: string): Promise<void> {
        try {
            await this.redisService.del(RedisPrefix.SUBJECT, `userId:${userId}`);

            const subjects = await this.findIdsByUserId(userId);
            for (const subject of subjects) {
                await this.redisService.del(RedisPrefix.SUBJECT, `id:${subject.id}`);
            }
        } catch (error) {
            this.logger.warn(`Failed to clear subject cache: ${describeError(error)}`);
        }
    }

    // Count distinct vocabs per subject for a user, in one query (not cached — invalidation on every vocab mutation isn't worth it here)
    public async countVocabsGroupedBySubject(userId: string): Promise<Map<string, number>> {
        const rows = await this.prisma.$queryRaw<Array<{ subjectId: string; count: bigint }>>`
            SELECT tts."subject_id" AS "subjectId", COUNT(DISTINCT tt."vocab_id") AS count
            FROM "text_target_subject" tts
            INNER JOIN "text_target" tt ON tt."id" = tts."text_target_id"
            INNER JOIN "subject" s ON s."id" = tts."subject_id"
            WHERE s."user_id" = ${userId}
            GROUP BY tts."subject_id"
        `;

        return new Map(rows.map((row) => [row.subjectId, Number(row.count)]));
    }

    // Count the number of vocabs using this subject
    public async countVocabsBySubjectId(subjectId: string, userId: string): Promise<number> {
        return this.prisma.vocab.count({
            where: {
                userId,
                textTargets: {
                    some: {
                        textTargetSubjects: {
                            some: { subjectId },
                        },
                    },
                },
            },
        });
    }

    // Get sample vocabs to display in error message
    public async findSampleVocabsBySubjectId(subjectId: string, userId: string, limit: number = 3): Promise<Array<{ id: string; textSource: string }>> {
        return this.prisma.vocab.findMany({
            where: {
                userId,
                textTargets: {
                    some: {
                        textTargetSubjects: {
                            some: { subjectId },
                        },
                    },
                },
            },
            select: { id: true, textSource: true },
            take: limit,
        });
    }

    // Delete subject in transaction with Serializable isolation
    public async deleteInTransaction(id: string, userId?: string): Promise<Subject> {
        return this.runInTransaction(
            async (tx) => {
                // Re-check inside transaction to prevent race condition
                const count = await tx.vocab.count({
                    where: {
                        userId,
                        textTargets: {
                            some: {
                                textTargetSubjects: {
                                    some: { subjectId: id },
                                },
                            },
                        },
                    },
                });

                if (count > 0) {
                    throw new SubjectInUseException(id, 'Unknown', count);
                }

                // Build WHERE clause for the subject
                const where: { id: string; userId?: string } = { id };
                if (userId) {
                    where.userId = userId;
                }

                // Delete subject
                const subject = await tx.subject.delete({ where });

                // Clear Redis caches
                await this.redisService.del(RedisPrefix.SUBJECT, `id:${id}`);
                if (subject.userId) {
                    await this.redisService.del(RedisPrefix.SUBJECT, `userId:${subject.userId}`);
                }

                return subject;
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
    }
}
