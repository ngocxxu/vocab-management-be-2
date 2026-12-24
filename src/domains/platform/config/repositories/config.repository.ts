import { BaseRepository } from '@/database';
import { PrismaService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { Config, ConfigScope, Prisma } from '@prisma/client';

@Injectable()
export class ConfigRepository extends BaseRepository {
    public constructor(prismaService: PrismaService) {
        super(prismaService);
    }

    public async findSystemConfig(key: string): Promise<Config | null> {
        return this.prisma.config.findFirst({
            where: {
                scope: ConfigScope.SYSTEM,
                userId: null,
                key,
                isActive: true,
            },
        });
    }

    public async findSystemConfigs(keys: string[]): Promise<Config[]> {
        return this.prisma.config.findMany({
            where: {
                scope: ConfigScope.SYSTEM,
                userId: null,
                key: { in: keys },
                isActive: true,
            },
        });
    }

    public async findUserConfig(userId: string, key: string): Promise<Config | null> {
        return this.prisma.config.findFirst({
            where: {
                scope: ConfigScope.USER,
                userId,
                key,
                isActive: true,
            },
        });
    }

    public async findConfig(userId: string | null, key: string): Promise<Config | null> {
        if (userId) {
            const userConfig = await this.findUserConfig(userId, key);
            if (userConfig) {
                return userConfig;
            }
        }

        return this.findSystemConfig(key);
    }

    public async findSystemConfigForUpdate(key: string): Promise<Config | null> {
        return this.prisma.config.findFirst({
            where: {
                scope: ConfigScope.SYSTEM,
                userId: null,
                key,
            },
        });
    }

    public async findUserConfigForUpdate(userId: string, key: string): Promise<Config | null> {
        return this.prisma.config.findFirst({
            where: {
                scope: ConfigScope.USER,
                userId,
                key,
            },
        });
    }

    public async createSystemConfig(key: string, value: Prisma.InputJsonValue): Promise<Config> {
        return this.prisma.config.create({
            data: {
                scope: ConfigScope.SYSTEM,
                userId: null,
                key,
                value,
                isActive: true,
            },
        });
    }

    public async updateSystemConfig(id: string, value: Prisma.InputJsonValue): Promise<Config> {
        return this.prisma.config.update({
            where: { id },
            data: {
                value,
                isActive: true,
            },
        });
    }

    public async upsertSystemConfig(key: string, value: Prisma.InputJsonValue): Promise<Config> {
        return this.runInTransaction(async (tx) => {
            const existing = await tx.config.findFirst({
                where: {
                    scope: ConfigScope.SYSTEM,
                    userId: null,
                    key,
                },
            });

            if (existing) {
                return tx.config.update({
                    where: { id: existing.id },
                    data: {
                        value,
                        isActive: true,
                    },
                });
            }

            return tx.config.create({
                data: {
                    scope: ConfigScope.SYSTEM,
                    userId: null,
                    key,
                    value,
                    isActive: true,
                },
            });
        });
    }

    /**
     * Compare-and-set on a system config. With `expected` set, one conditional UPDATE writes only while the stored JSON still equals
     * it. With `expected` null, an INSERT writes only when no row exists yet. False means another writer won the race.
     */
    public async compareAndSetSystemConfig(key: string, expected: Prisma.InputJsonValue | null, next: Prisma.InputJsonValue): Promise<boolean> {
        if (expected === null) {
            try {
                await this.createSystemConfig(key, next);
                return true;
            } catch (error) {
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                    return false;
                }
                throw error;
            }
        }

        const { count } = await this.prisma.config.updateMany({
            where: { scope: ConfigScope.SYSTEM, userId: null, key, isActive: true, value: { equals: expected } },
            data: { value: next },
        });

        return count === 1;
    }

    public async upsertUserConfig(userId: string, key: string, value: Prisma.InputJsonValue): Promise<Config> {
        return this.prisma.config.upsert({
            where: {
                scope_userId_key: {
                    scope: ConfigScope.USER,
                    userId,
                    key,
                },
            },
            update: {
                value,
                isActive: true,
            },
            create: {
                scope: ConfigScope.USER,
                userId,
                key,
                value,
                isActive: true,
            },
        });
    }

    public async deleteConfig(id: string): Promise<Config> {
        return this.prisma.config.delete({
            where: { id },
        });
    }
}
