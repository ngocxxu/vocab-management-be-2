import { LoggerService } from '@/shared/services/logger.service';
import { Global, Module } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { SSEController } from './controllers';
import { SSEService, SSEPublisherService } from './services';
import { SSEModule } from './sse.module';

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

// Stands in for the global LoggerService that SharedModule provides in the app.
@Global()
@Module({
    providers: [{ provide: LoggerService, useValue: logger }],
    exports: [LoggerService],
})
class TestLoggerModule {}

describe('SSEModule', () => {
    let module: TestingModule;

    beforeEach(async () => {
        module = await Test.createTestingModule({
            imports: [TestLoggerModule, SSEModule],
        }).compile();
    });

    it('should be defined', () => {
        expect(module).toBeDefined();
    });

    it('should have SSEController defined', () => {
        const controller = module.get<SSEController>(SSEController);
        expect(controller).toBeDefined();
    });

    it('should have SSEService defined', () => {
        const service = module.get<SSEService>(SSEService);
        expect(service).toBeDefined();
    });

    it('should have SSEPublisherService defined', () => {
        const publisher = module.get<SSEPublisherService>(SSEPublisherService);
        expect(publisher).toBeDefined();
    });
});
