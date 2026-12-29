import { Roles } from '@/auth/decorators/roles.decorator';
import { RolesGuard } from '@/shared';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FlagGradingInput } from '../dto';
import { AdminVocabTrainerGradingController } from './admin-vocab-trainer-grading.controller';

// Every admin route must be admin-only on the method itself (CLAUDE.md: RolesGuard + @Roles on each method).
describe('AdminVocabTrainerGradingController', () => {
    const reflector = new Reflector();
    const routes = ['getGradingState', 'flagGrading', 'regradeGrading'] as const;

    test.each(routes)('%s is guarded by RolesGuard and allows only ADMIN', (method) => {
        const handler = Reflect.get(AdminVocabTrainerGradingController.prototype, method) as (...args: never[]) => unknown;

        expect(reflector.get(Roles, handler)).toEqual([UserRole.ADMIN]);
        expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(RolesGuard);
    });

    test('the flag reason is required, trimmed, and at most 500 characters', async () => {
        const blank = await validate(plainToInstance(FlagGradingInput, { reason: '   ' }));
        const tooLong = await validate(plainToInstance(FlagGradingInput, { reason: 'x'.repeat(501) }));
        const valid = await validate(plainToInstance(FlagGradingInput, { reason: '  The answer key is wrong  ' }));

        expect(blank.length).toBeGreaterThan(0);
        expect(tooLong.length).toBeGreaterThan(0);
        expect(valid).toHaveLength(0);
        expect(plainToInstance(FlagGradingInput, { reason: '  The answer key is wrong  ' }).reason).toBe('The answer key is wrong');
    });
});
