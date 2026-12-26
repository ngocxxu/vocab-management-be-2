import type { TranslatedTextTargetResult } from '../../../ai/services/ai-translation.service';
import type { GenerateSubjectsDto } from '../../../catalog/subject/dto';
import { WsAuthService } from '@/auth';
import { getWsCorsOptions } from '@/shared';
import { LoggerService } from '@/shared/services/logger.service';
import { WebSocketGateway, WebSocketServer, SubscribeMessage, OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, ConnectedSocket } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { MultipleChoiceQuestion } from '../../../ai/utils/type.util';

@WebSocketGateway({
    cors: getWsCorsOptions(),
    namespace: '/notification',
})
export class NotificationGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
    @WebSocketServer()
    public server: Server;

    public constructor(
        private readonly wsAuthService: WsAuthService,
        private readonly logger: LoggerService,
    ) {}

    @SubscribeMessage('join-user-room')
    public handleJoinUserRoom(@ConnectedSocket() client: Socket): void {
        const userId = (client.data as Record<string, unknown>).userId as string | undefined;
        if (userId) {
            this.joinUserRoom(userId, client);
            client.emit('joined-user-room', { userId });
        }
    }

    public afterInit(server: Server): void {
        this.logger.info('Notification Gateway initialized');

        server.use((socket: Socket, next: (err?: Error) => void) => {
            this.wsAuthService
                .authenticateSocket(socket)
                .then((authUser) => {
                    socket.data = { userId: authUser.id } as Record<string, unknown>;
                    next();
                })
                .catch((error: unknown) => {
                    const message = error instanceof Error ? error.message : 'Authentication failed';
                    next(new Error(message));
                });
        });
    }

    public handleConnection(client: Socket): void {
        const userId = (client.data as Record<string, unknown>).userId as string | undefined;
        this.logger.info(`Notification client connected: ${client.id} userId=${userId ?? 'unknown'}`);
        client.emit('connected', { message: 'Connected to notifications', clientId: client.id });
    }

    public handleDisconnect(client: Socket): void {
        this.logger.info(`Notification client disconnected: ${client.id}`);
    }

    public sendToAll(message: string, data?: unknown): void {
        this.server.emit('notification', { message, data, timestamp: new Date().toISOString() });
        this.logger.info('Sent notification to all');
    }

    public sendToUser(userId: string, message: string, data?: unknown): void {
        this.server.to(`user-${userId}`).emit('notification', {
            message,
            data,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Sent notification to user ${userId}`);
    }

    /**
     * Tells the user's open trainer list that one of its AI jobs was queued, started or ended. The list reloads the whole page on
     * this event, so the payload is only a hint. Same namespace and room as the other user events.
     */
    public emitTrainerJobChanged(userId: string, payload: { trainerId: string; jobType: string; state: 'queued' | 'running' | 'stopping' | 'ended' }): void {
        this.server.to(`user-${userId}`).emit('vocab-trainer:job-changed', payload);
    }

    public joinUserRoom(userId: string, client: Socket): void {
        void client.join(`user-${userId}`);
        this.logger.info(`User ${userId} joined notification room`);
    }

    public emitAudioEvaluationProgress(
        userId: string,
        jobId: string,
        status: 'evaluating' | 'completed' | 'failed',
        data?: { transcript?: string; markdownReport?: string; error?: string },
    ): void {
        this.server.to(`user-${userId}`).emit('audio-evaluation-progress', {
            jobId,
            status,
            data,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Audio evaluation progress sent to user ${userId}: ${status}`);
    }

    public emitMultipleChoiceGenerationProgress(
        userId: string,
        jobId: string,
        status: 'generating' | 'completed' | 'failed',
        data?: { questions?: MultipleChoiceQuestion[]; error?: string },
    ): void {
        this.server.to(`user-${userId}`).emit('multiple-choice-generation-progress', {
            jobId,
            status,
            data,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Multiple choice generation progress sent to user ${userId}: ${status}`);
    }

    public emitDialogueGenerationProgress(
        userId: string,
        jobId: string,
        status: 'generating' | 'completed' | 'failed',
        data?: { questions?: Array<{ speaker: string; text: string }>; error?: string },
    ): void {
        this.server.to(`user-${userId}`).emit('dialogue-generation-progress', {
            jobId,
            status,
            data,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Dialogue generation progress sent to user ${userId}: ${status}`);
    }

    public emitFillInBlankChoiceGenerationProgress(
        userId: string,
        jobId: string,
        status: 'generating' | 'completed' | 'failed',
        data?: { questions?: MultipleChoiceQuestion[]; error?: string },
    ): void {
        this.server.to(`user-${userId}`).emit('fill-in-blank-choice-generation-progress', {
            jobId,
            status,
            data,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Fill-in-blank choice generation progress sent to user ${userId}: ${status}`);
    }

    public emitSubjectGenerateResult(userId: string, jobId: string, textTarget: string, result: GenerateSubjectsDto): void {
        this.server.to(`user-${userId}`).emit('subject-generate-result', {
            jobId,
            textTarget,
            result,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Subject generate result sent to user ${userId}`);
    }

    public emitVocabGenerateTextTargetResult(userId: string, jobId: string, textSource: string, result: TranslatedTextTargetResult): void {
        this.server.to(`user-${userId}`).emit('vocab-generate-text-target-result', {
            jobId,
            textSource,
            result,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Vocab generate text target result sent to user ${userId}`);
    }

    public emitFillInBlankEvaluationProgress(
        userId: string,
        jobId: string,
        status: 'evaluating' | 'completed' | 'failed',
        data?: {
            evaluations?: Array<{ isCorrect: boolean; explanation?: string }>;
            results?: Array<{
                status: string;
                userSelected: string;
                systemSelected: string;
                data?: { explanation?: string };
            }>;
            error?: string;
        },
    ): void {
        this.server.to(`user-${userId}`).emit('fill-in-blank-evaluation-progress', {
            jobId,
            status,
            data,
            timestamp: new Date().toISOString(),
        });
        this.logger.info(`Fill-in-blank evaluation progress sent to user ${userId}: ${status}`);
    }
}
