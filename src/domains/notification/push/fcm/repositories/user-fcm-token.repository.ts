import { BaseRepository } from '@/database';
import { PrismaService } from '@/shared';
import { Injectable } from '@nestjs/common';
import { Prisma, UserFcmToken } from '@prisma/client';

@Injectable()
export class UserFcmTokenRepository extends BaseRepository {
    public constructor(prismaService: PrismaService) {
        super(prismaService);
    }

    public async findByUserAndToken(userId: string, fcmToken: string): Promise<UserFcmToken | null> {
        return this.prisma.userFcmToken.findUnique({
            where: {
                userId_fcmToken: { userId, fcmToken },
            },
        });
    }

    public async updateByUserAndToken(userId: string, fcmToken: string, data: Prisma.UserFcmTokenUpdateInput): Promise<UserFcmToken> {
        return this.prisma.userFcmToken.update({
            where: { userId_fcmToken: { userId, fcmToken } },
            data,
        });
    }

    public async create(data: Prisma.UserFcmTokenUncheckedCreateInput): Promise<UserFcmToken> {
        return this.prisma.userFcmToken.create({ data });
    }

    /** A device token belongs to one user at a time: once `userId` registers it, other users' active rows for it go inactive. */
    public async deactivateForOtherUsers(userId: string, fcmToken: string): Promise<number> {
        const result = await this.prisma.userFcmToken.updateMany({
            where: { fcmToken, userId: { not: userId }, isActive: true },
            data: { isActive: false, deletedAt: new Date() },
        });
        return result.count;
    }

    public async findManyActiveByUserId(userId: string): Promise<UserFcmToken[]> {
        return this.prisma.userFcmToken.findMany({
            where: { userId, isActive: true },
            orderBy: { createdAt: 'desc' },
        });
    }

    public async findManyActiveByUserIds(userIds: string[]): Promise<UserFcmToken[]> {
        return this.prisma.userFcmToken.findMany({
            where: {
                userId: { in: userIds },
                isActive: true,
            },
        });
    }
}
