import type { Auth0IdToken, AuthUser } from '../interfaces/auth-user.interface';
import { LoggerService } from '@/shared/services/logger.service';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { JWTPayload, jwtVerify } from 'jose';

import { Auth0JwksProvider } from './auth0-jwks.provider';

const AUTH0_ALGORITHMS = ['RS256'];

@Injectable()
export class AuthTokenService {
    public constructor(
        private readonly configService: ConfigService,
        private readonly auth0Jwks: Auth0JwksProvider,
        private readonly logger: LoggerService,
    ) {}

    public extractBearerToken(request: Request): string | null {
        const header = request.headers.authorization;
        if (!header?.startsWith('Bearer ')) {
            return null;
        }
        const [, token] = header.split(' ');
        return token || null;
    }

    public async resolveAuthUser(token: string): Promise<AuthUser> {
        return this.verifyAuth0(token);
    }

    /**
     * Verifies an Auth0 ID token (never an access token): RS256 signature, issuer, `aud` = the web app's client id, `exp`.
     * Used as the proof in the account link (ADR 0004). Every failure is the same `id_token_invalid`; the cause stays in the log.
     */
    public async verifyIdToken(idToken: string): Promise<Auth0IdToken> {
        const issuer = this.configService.get<string>('auth0.issuer');
        const clientId = this.configService.get<string>('auth0.clientId');
        if (!issuer || !clientId) {
            throw new UnauthorizedException('id_token_invalid');
        }
        try {
            const { payload } = await jwtVerify(idToken, this.auth0Jwks.getKeyResolver(), {
                issuer,
                audience: clientId,
                algorithms: AUTH0_ALGORITHMS,
                requiredClaims: ['sub', 'exp'],
            });
            if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
                throw new UnauthorizedException('id_token_invalid');
            }
            return {
                issuer,
                subject: payload.sub,
                nonce: typeof payload.nonce === 'string' && payload.nonce.length > 0 ? payload.nonce : undefined,
                authTime: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
                email: typeof payload.email === 'string' && payload.email.length > 0 ? payload.email : null,
                // Only a real boolean `true` verifies; the string "true" does not.
                emailVerified: payload.email_verified === true,
            };
        } catch (error) {
            if (error instanceof UnauthorizedException) {
                throw error;
            }
            this.logger.warn(`Auth0 ID token rejected: ${error instanceof Error ? error.name : 'unknown error'}`);
            throw new UnauthorizedException('id_token_invalid');
        }
    }

    /**
     * Verifies an Auth0 access token for a given audience. The MCP endpoint passes its own audience, so a web-app token
     * (a different `aud`) is rejected there, and an MCP token is rejected on the REST routes that use the web audience.
     */
    public async verifyAccessToken(token: string, audience: string): Promise<AuthUser> {
        return this.verifyAuth0(token, audience);
    }

    private async verifyAuth0(token: string, audience = this.configService.get<string>('auth0.audience')): Promise<AuthUser> {
        const issuer = this.configService.get<string>('auth0.issuer');
        if (!issuer || !audience) {
            throw new UnauthorizedException('Invalid or expired token');
        }
        try {
            const { payload } = await jwtVerify(token, this.auth0Jwks.getKeyResolver(), {
                issuer,
                audience,
                algorithms: AUTH0_ALGORITHMS,
                requiredClaims: ['sub', 'exp'],
            });
            if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
                throw new UnauthorizedException('Invalid or expired token');
            }
            const claims = this.readNamespacedClaims(payload);
            // Roles come only from the database, so token role claims are never read.
            return {
                id: payload.sub,
                email: claims.email,
                emailVerified: claims.emailVerified,
                profile: claims.profile,
                roles: [],
                provider: 'auth0',
                issuer,
                subject: payload.sub,
                clientId: typeof payload.azp === 'string' ? payload.azp : null,
                scopes: typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : undefined,
            };
        } catch (error) {
            if (error instanceof UnauthorizedException) {
                throw error;
            }
            // Callers get one generic message; the cause (expired, wrong audience, key fetch failure) stays in the log.
            this.logger.warn(`Auth0 token rejected: ${error instanceof Error ? error.name : 'unknown error'}`);
            throw new UnauthorizedException('Invalid or expired token');
        }
    }

    /** Auth0 only puts custom claims in access tokens under a namespace; without one nothing is read and the email counts as unverified. */
    private readNamespacedClaims(payload: JWTPayload): { email: string | null; emailVerified: boolean; profile: AuthUser['profile'] } {
        const namespace = this.configService.get<string>('auth0.claimNamespace');
        const text = (name: string): string | undefined => {
            const value = namespace ? payload[`${namespace}${name}`] : undefined;
            return typeof value === 'string' && value.length > 0 ? value : undefined;
        };
        return {
            email: text('email') ?? null,
            // Only a real boolean `true` verifies; the string "true" does not.
            emailVerified: namespace ? payload[`${namespace}email_verified`] === true : false,
            profile: { firstName: text('given_name'), lastName: text('family_name'), avatar: text('picture') },
        };
    }
}
