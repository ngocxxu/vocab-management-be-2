import type { AiCallOptions } from '../providers/ai-provider.interface';
import { LoggerService } from '@/shared/services/logger.service';
import { describeError } from '@/shared/utils/error-description.util';
import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { AI_TASK } from '../constants/ai-task.constant';
import { AI_CONFIG } from '../utils/const.util';
import { AiTaskRunner } from './ai-task-runner.service';

@Injectable()
export class AiAudioService {
    public constructor(
        private readonly aiTaskRunner: AiTaskRunner,
        private readonly logger: LoggerService,
    ) {}

    public async downloadAudioFromCloudinary(fileId: string, call: AiCallOptions = {}): Promise<Buffer> {
        try {
            const cloudinaryUrl = process.env.CLOUDINARY_URL;
            if (!cloudinaryUrl) {
                throw new Error('CLOUDINARY_URL environment variable is required');
            }

            const urlMatch = /cloudinary:\/\/([^:]+):([^@]+)@(.+)/.exec(cloudinaryUrl);
            if (!urlMatch) {
                throw new Error('Invalid CLOUDINARY_URL format');
            }

            const [, , , cloudName] = urlMatch;
            const url = `https://res.cloudinary.com/${cloudName}/raw/upload/${fileId}`;

            const response = await axios.get(url, {
                responseType: 'arraybuffer',
                signal: call.signal,
            });

            return Buffer.from(response.data);
        } catch (error) {
            this.logger.error(`Failed to download audio from Cloudinary: ${describeError(error)}`);
            throw new Error(`Failed to download audio: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Transcribes with the audio task's provider and model. A call that was cancelled or timed out is not retried:
     * its caller has already given up.
     */
    public async transcribeAudio(audioBuffer: Buffer, mimeType: string, sourceLanguage: string, userId?: string, call: AiCallOptions = {}): Promise<string> {
        for (let attempt = 0; ; attempt += 1) {
            try {
                return await this.aiTaskRunner.run(AI_TASK.AUDIO_TRANSCRIPTION, userId, call, async ({ provider, options }) =>
                    provider.transcribeAudio(audioBuffer, mimeType, sourceLanguage, userId, options),
                );
            } catch (error) {
                this.logger.error(`Error transcribing audio (attempt ${attempt + 1}): ${describeError(error)}`);

                if (attempt >= AI_CONFIG.maxRetries || call.signal?.aborted) {
                    throw error;
                }

                this.logger.warn('Retrying audio transcription...');
                await new Promise((resolve) => setTimeout(resolve, AI_CONFIG.retryDelayMs * (attempt + 1)));
            }
        }
    }
}
