import type { DialogueGenerationJobData } from '../interfaces/job-payloads';
import { EReminderType } from '@/domains/reminder/utils';
import { InjectQueue } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import type { JobOptions, Queue } from 'bull';
import { QUEUE_CONFIG } from '../config/queue.config';
import { JOB_NAMES } from '../constants/queue.constants';
import { BaseProducer } from './base.producer';

@Injectable()
export class DialogueGenerationProducer extends BaseProducer {
    public constructor(@InjectQueue(EReminderType.DIALOGUE_GENERATION) queue: Queue) {
        super(queue, QUEUE_CONFIG[EReminderType.DIALOGUE_GENERATION].defaultJobOptions);
    }

    public async generateDialogue(data: DialogueGenerationJobData, opts?: JobOptions): Promise<{ jobId: string }> {
        return this.addJob(JOB_NAMES.generateDialogue, data, opts);
    }
}
