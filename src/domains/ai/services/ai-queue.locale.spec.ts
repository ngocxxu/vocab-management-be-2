import { forwardingDispatcher } from '../testing/ai-dispatcher-test-kit';
import { AiQueueService } from './ai-queue.service';

describe('AiQueueService locale', () => {
    it('passes the UI locale into the fill-in-blank evaluation job', async () => {
        // Arrange
        const fillInBlankProducer = { evaluateAnswers: jest.fn().mockResolvedValue({ jobId: 'job-1' }) };
        const lock = {
            acquireOrGetActive: jest.fn().mockResolvedValue({ acquired: true, job: { jobId: 'job-1', lockToken: 'tok' } }),
            releaseIfOwned: jest.fn(),
            toResponse: jest.fn(),
        };
        const dispatcher = forwardingDispatcher(async (job) => {
            await fillInBlankProducer.evaluateAnswers(job.data as never, { jobId: job.jobId });
        });
        const unused = {} as never;
        const service = new AiQueueService(unused, unused, unused, fillInBlankProducer as never, lock as never, unused, dispatcher);

        // Act
        await service.queueFillInBlankEvaluation({
            userId: 'u1',
            vocabTrainerId: 't1',
            jobType: 'fill-in-blank',
            queueName: 'fill-in-blank-evaluation',
            evaluations: [],
            answerSubmissions: [],
            locale: 'vi',
            decideAttempt: jest.fn().mockResolvedValue({ countsAsAttempt: true, submittedAt: '2026-11-23T10:00:00.000Z' }),
            recordAttempt: jest.fn().mockResolvedValue(jest.fn().mockResolvedValue(undefined)),
        } as never);

        // Assert
        expect(fillInBlankProducer.evaluateAnswers).toHaveBeenCalledWith(expect.objectContaining({ locale: 'vi', jobId: 'job-1', lockToken: 'tok' }), { jobId: 'job-1' });
    });
});
