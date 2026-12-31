import 'reflect-metadata';

import { RolesGuard } from '@/shared';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { ClassicSettingsService } from '../services/classic-settings.service';
import { ClassicSettingsController } from './classic-settings.controller';

describe('ClassicSettingsController', () => {
    let app: INestApplication;
    const classicSettingsService = { getSettings: jest.fn(), updateSettings: jest.fn() };

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            controllers: [ClassicSettingsController],
            providers: [{ provide: ClassicSettingsService, useValue: classicSettingsService }],
        })
            .overrideGuard(RolesGuard)
            .useValue({ canActivate: () => true })
            .compile();

        app = moduleRef.createNestApplication();
        app.use((req: Request & { currentUser?: unknown }, _res: Response, next: NextFunction) => {
            req.currentUser = { id: 'u1', role: 'MEMBER' };
            next();
        });
        // The same options as the real server
        app.useGlobalPipes(new ValidationPipe({ forbidNonWhitelisted: true, transform: true }));
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('GET returns the Classic settings of the current user', async () => {
        // Arrange
        classicSettingsService.getSettings.mockResolvedValue({ direction: 'MIXED' });

        // Act
        const res = await request(app.getHttpServer()).get('/classic-settings').expect(200);

        // Assert
        expect(res.body).toEqual({ direction: 'MIXED' });
        expect(classicSettingsService.getSettings).toHaveBeenCalledWith('u1');
    });

    test('PUT saves the direction the body carries for the current user', async () => {
        // Arrange
        classicSettingsService.updateSettings.mockResolvedValue({ direction: 'TARGET_TO_SOURCE' });

        // Act
        const res = await request(app.getHttpServer()).put('/classic-settings').send({ direction: 'TARGET_TO_SOURCE' }).expect(200);

        // Assert
        expect(res.body).toEqual({ direction: 'TARGET_TO_SOURCE' });
        expect(classicSettingsService.updateSettings).toHaveBeenCalledWith('u1', 'TARGET_TO_SOURCE');
    });

    test('PUT still accepts the old key fillInBlankDirection from an older client', async () => {
        // Arrange
        classicSettingsService.updateSettings.mockResolvedValue({ direction: 'SOURCE_TO_TARGET' });

        // Act
        await request(app.getHttpServer()).put('/classic-settings').send({ fillInBlankDirection: 'SOURCE_TO_TARGET' }).expect(200);

        // Assert
        expect(classicSettingsService.updateSettings).toHaveBeenCalledWith('u1', 'SOURCE_TO_TARGET');
    });

    test('PUT uses direction when both keys are sent', async () => {
        // Arrange
        classicSettingsService.updateSettings.mockResolvedValue({ direction: 'MIXED' });

        // Act
        await request(app.getHttpServer()).put('/classic-settings').send({ direction: 'MIXED', fillInBlankDirection: 'TARGET_TO_SOURCE' }).expect(200);

        // Assert
        expect(classicSettingsService.updateSettings).toHaveBeenCalledWith('u1', 'MIXED');
    });

    test('PUT rejects an invalid old key too, and saves nothing', async () => {
        // Act
        await request(app.getHttpServer()).put('/classic-settings').send({ fillInBlankDirection: 'SIDEWAYS' }).expect(400);

        // Assert
        expect(classicSettingsService.updateSettings).not.toHaveBeenCalled();
    });

    test('PUT rejects a direction that is not one of the three values, and saves nothing', async () => {
        // Act
        await request(app.getHttpServer()).put('/classic-settings').send({ direction: 'SIDEWAYS' }).expect(400);

        // Assert
        expect(classicSettingsService.updateSettings).not.toHaveBeenCalled();
    });

    test('PUT rejects a body without the direction', async () => {
        // Act
        await request(app.getHttpServer()).put('/classic-settings').send({}).expect(400);

        // Assert
        expect(classicSettingsService.updateSettings).not.toHaveBeenCalled();
    });
});
