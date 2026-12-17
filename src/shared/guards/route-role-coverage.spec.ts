import { RolesGuard } from '@/auth/guards/roles.guard';
import { LanguageFolderController } from '@/domains/catalog/language-folder/controllers/language-folder.controller';
import { FcmController } from '@/domains/notification/push/fcm/controllers/fcm.controller';
import { ConfigController } from '@/domains/platform/config/controllers/config.controller';
import { SSEController } from '@/domains/platform/sse/controllers/sse.controller';
import { Roles } from '@/shared/decorators';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

/**
 * CLAUDE.md rule: every route method carries @UseGuards(RolesGuard) and @Roles([...]).
 * RolesGuard alone is a no-op when @Roles is missing, so both must be checked.
 */
const CONTROLLERS: Array<{ name: string; controller: new (...args: never[]) => object }> = [
    { name: 'FcmController', controller: FcmController },
    { name: 'ConfigController', controller: ConfigController },
    { name: 'SSEController', controller: SSEController },
    { name: 'LanguageFolderController', controller: LanguageFolderController },
];

interface RouteHandler {
    method: string;
    handler: (...args: unknown[]) => unknown;
}

function routeHandlers(controller: new (...args: never[]) => object): RouteHandler[] {
    const proto = controller.prototype as Record<string, unknown>;

    return Object.getOwnPropertyNames(proto)
        .filter((name) => name !== 'constructor' && typeof proto[name] === 'function')
        .filter((name) => Reflect.getMetadata(PATH_METADATA, proto[name] as object) !== undefined)
        .map((name) => ({ method: name, handler: proto[name] as (...args: unknown[]) => unknown }));
}

describe('route role coverage', () => {
    const reflector = new Reflector();

    describe.each(CONTROLLERS)('$name', ({ controller }) => {
        const handlers = routeHandlers(controller);

        it('has at least one route', () => {
            // Arrange / Act / Assert
            expect(handlers.length).toBeGreaterThan(0);
        });

        it.each(handlers)('applies RolesGuard to $method', ({ handler }) => {
            // Arrange
            const guards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, handler) ?? [];

            // Act
            const hasRolesGuard = guards.includes(RolesGuard);

            // Assert
            expect(hasRolesGuard).toBe(true);
        });

        it.each(handlers)('declares @Roles on $method', ({ handler }) => {
            // Act
            const requiredRoles = reflector.get(Roles, handler);

            // Assert
            expect(requiredRoles?.length).toBeGreaterThan(0);
        });
    });
});
