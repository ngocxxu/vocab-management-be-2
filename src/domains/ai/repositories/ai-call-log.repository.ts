import { BaseRepository } from '@/database/base.repository';
import { PrismaService } from '@/shared/services/prisma.service';
import { Injectable } from '@nestjs/common';
import { AiCallStatus, Prisma } from '@prisma/client';

export interface AiCallLogInput {
    task: string;
    provider: string;
    model: string;
    status: AiCallStatus;
    latencyMs: number;
}

/** One row of the usage summary: the calls one task made with one provider and model in the window. */
export interface AiCallUsageRow {
    task: string;
    provider: string;
    model: string;
    calls: number;
    ok: number;
    timeout: number;
    cancelled: number;
    rejected: number;
    error: number;
    latencyP50Ms: number | null;
    latencyP95Ms: number | null;
    lastUsedAt: Date;
}

@Injectable()
export class AiCallLogRepository extends BaseRepository {
    public constructor(prismaService: PrismaService) {
        super(prismaService);
    }

    public async create(input: AiCallLogInput): Promise<void> {
        await this.prisma.aiCallLog.create({ data: input });
    }

    /** Deletes the rows created before the cutoff. Returns how many were deleted. */
    public async deleteCreatedBefore(cutoff: Date): Promise<number> {
        const result = await this.prisma.aiCallLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
        return result.count;
    }

    /**
     * Admin usage summary across all users, grouped by task, provider and model. The latency percentiles use successful
     * calls only, so a fast failure does not make a model look fast. It is an admin aggregate, so it has no userId filter.
     */
    public async summarizeSince(since: Date): Promise<AiCallUsageRow[]> {
        return this.prisma.$queryRaw<AiCallUsageRow[]>(Prisma.sql`
            SELECT
                task,
                provider,
                model,
                COUNT(*)::int AS calls,
                COUNT(*) FILTER (WHERE status = 'OK')::int AS ok,
                COUNT(*) FILTER (WHERE status = 'TIMEOUT')::int AS timeout,
                COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
                COUNT(*) FILTER (WHERE status = 'REJECTED')::int AS rejected,
                COUNT(*) FILTER (WHERE status = 'ERROR')::int AS error,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE status = 'OK') AS "latencyP50Ms",
                percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE status = 'OK') AS "latencyP95Ms",
                MAX(created_at) AS "lastUsedAt"
            FROM ai_call_log
            WHERE created_at >= ${since}
            GROUP BY task, provider, model
        `);
    }
}
