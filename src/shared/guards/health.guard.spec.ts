import { ExecutionContext } from '@nestjs/common';
import { HealthGuard } from './health.guard';

function createContext(authorization?: string): ExecutionContext {
    const request = { headers: authorization === undefined ? {} : { authorization } };

    return { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

describe('HealthGuard', () => {
    const originalToken = process.env.HEALTH_TOKEN;

    afterEach(() => {
        if (originalToken === undefined) {
            delete process.env.HEALTH_TOKEN;
        } else {
            process.env.HEALTH_TOKEN = originalToken;
        }
    });

    it('allows a request whose bearer token matches HEALTH_TOKEN', () => {
        // Arrange
        process.env.HEALTH_TOKEN = 'health-secret';
        const guard = new HealthGuard();

        // Act
        const allowed = guard.canActivate(createContext('Bearer health-secret'));

        // Assert
        expect(allowed).toBe(true);
    });

    it('rejects a request whose bearer token does not match HEALTH_TOKEN', () => {
        // Arrange
        process.env.HEALTH_TOKEN = 'health-secret';
        const guard = new HealthGuard();

        // Act
        const allowed = guard.canActivate(createContext('Bearer health-secreX'));

        // Assert
        expect(allowed).toBe(false);
    });

    it('rejects every request when HEALTH_TOKEN is unset, including a literal "Bearer undefined"', () => {
        // Arrange
        delete process.env.HEALTH_TOKEN;
        const guard = new HealthGuard();

        // Act
        const allowed = guard.canActivate(createContext('Bearer undefined'));

        // Assert
        expect(allowed).toBe(false);
    });

    it('rejects every request when HEALTH_TOKEN is empty, including a bare "Bearer " header', () => {
        // Arrange
        process.env.HEALTH_TOKEN = '';
        const guard = new HealthGuard();

        // Act
        const allowed = guard.canActivate(createContext('Bearer '));

        // Assert
        expect(allowed).toBe(false);
    });

    it('rejects a request with no authorization header', () => {
        // Arrange
        process.env.HEALTH_TOKEN = 'health-secret';
        const guard = new HealthGuard();

        // Act
        const allowed = guard.canActivate(createContext());

        // Assert
        expect(allowed).toBe(false);
    });
});
