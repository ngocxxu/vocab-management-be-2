import { AllowUnprovisioned } from '@/auth/decorators';
import { CurrentUser as CurrentAuthUser } from '@/auth/decorators/current-user.decorator';
import type { AuthUser } from '@/auth/interfaces/auth-user.interface';
import { LoggerService, RolesGuard } from '@/shared';
import { CurrentUser, Roles } from '@/shared/decorators';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { User, UserRole } from '@prisma/client';

import { UserDto } from '../../user/dto';
import { LinkIdentityInput, LinkNonceDto, PasswordSetupDto, SignInMethodsDto, VerificationEmailDto } from '../dto';
import { AuthUnauthorizedException } from '../exceptions';
import { AccountLinkService, AddPasswordService, AuthService, ResendVerificationEmailService } from '../services';

@Controller('auth')
@ApiTags('authentication')
export class AuthController {
    public constructor(
        private readonly logger: LoggerService,
        private readonly authService: AuthService,
        private readonly accountLinkService: AccountLinkService,
        private readonly addPasswordService: AddPasswordService,
        private readonly resendVerificationEmailService: ResendVerificationEmailService,
    ) {}

    // No RolesGuard here on purpose: a user being provisioned has no database role yet. The global guard still requires a valid Auth0 token.
    @Post('sync')
    @HttpCode(HttpStatus.OK)
    @AllowUnprovisioned()
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Provision the User for the signed-in Auth0 identity (idempotent); call once after the Auth0 callback' })
    @ApiResponse({ status: HttpStatus.OK, type: UserDto, description: 'The User for this identity, created on the first call' })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing access token' })
    @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'email_not_verified' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'account_link_required: the email belongs to another User; an admin must link the account' })
    public async syncAuth0User(@CurrentAuthUser() authUser: AuthUser): Promise<UserDto> {
        const user = await this.authService.syncAuth0User(authUser);
        return new UserDto(user);
    }

    // Like sync, no RolesGuard: the login being verified has no database role yet. The global guard still requires a valid Auth0 token.
    @Post('resend-verification')
    @HttpCode(HttpStatus.OK)
    @AllowUnprovisioned()
    // Tight on purpose: each send makes Auth0 email an inbox. The per-login cooldown sits in the service.
    @Throttle({ default: { limit: 3, ttl: 60000 } })
    @ApiBearerAuth()
    @ApiOperation({ summary: "Ask Auth0 to send a new verification email to the signed-in login's own address (the address is never taken from the request)" })
    @ApiResponse({ status: HttpStatus.OK, type: VerificationEmailDto, description: 'Auth0 was asked to send the email, or there was nothing to send' })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing access token' })
    @ApiResponse({ status: HttpStatus.TOO_MANY_REQUESTS, description: 'Too many attempts' })
    public async resendVerification(@CurrentAuthUser() authUser: AuthUser): Promise<VerificationEmailDto> {
        await this.resendVerificationEmailService.resend(authUser);
        return new VerificationEmailDto(true);
    }

    @Get('identities')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiBearerAuth()
    @ApiOperation({ summary: "List the signed-in User's sign-in methods as provider labels (never the provider user id)" })
    @ApiResponse({ status: HttpStatus.OK, type: SignInMethodsDto })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing access token' })
    public async listSignInMethods(@CurrentUser() user: User): Promise<SignInMethodsDto> {
        const { methods, pending } = await this.accountLinkService.listSignInMethods(user.id);
        return new SignInMethodsDto(methods, pending);
    }

    @Post('identities/link-nonce')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @Throttle({ default: { limit: 10, ttl: 60000 } })
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Start connecting another sign-in method: a single-use nonce bound to the signed-in User, valid for 5 minutes' })
    @ApiResponse({ status: HttpStatus.CREATED, type: LinkNonceDto, description: 'The nonce to send to Auth0 with the second login' })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing session token' })
    @ApiResponse({ status: HttpStatus.TOO_MANY_REQUESTS, description: 'Too many nonce requests' })
    public async issueLinkNonce(@CurrentUser() user: User): Promise<LinkNonceDto> {
        return new LinkNonceDto(await this.accountLinkService.issueNonce(user));
    }

    @Post('identities/password')
    @HttpCode(HttpStatus.OK)
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    // Tight on purpose: every call can make Auth0 send an email, and the first one creates a login.
    @Throttle({ default: { limit: 3, ttl: 60000 } })
    @ApiBearerAuth()
    @ApiOperation({ summary: "Add a password sign-in method: creates the login for the User's own email and has Auth0 email a link to set the password (idempotent)" })
    @ApiResponse({ status: HttpStatus.OK, type: PasswordSetupDto, description: 'Auth0 was asked to send the email' })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing session token' })
    @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'email_not_verified: the User has no confirmed email' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'password_login_exists: a login with this email exists; connect it with the link flow' })
    @ApiResponse({ status: HttpStatus.TOO_MANY_REQUESTS, description: 'Too many attempts' })
    public async addPassword(@CurrentUser() user: User): Promise<PasswordSetupDto> {
        await this.addPasswordService.addPassword(user);
        return new PasswordSetupDto(true);
    }

    @Post('identities/link')
    @HttpCode(HttpStatus.OK)
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    // Tight on purpose: a link is a security-sensitive change, and a stolen proof should not be retried at speed.
    @Throttle({ default: { limit: 5, ttl: 60000 } })
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Connect another sign-in method to the signed-in User (idempotent). The session is the User; the body ID token proves control of the new method.' })
    @ApiResponse({ status: HttpStatus.OK, type: SignInMethodsDto, description: 'The sign-in methods after linking' })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing session token, or id_token_invalid' })
    @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'link_nonce_invalid, link_proof_stale (auth_time older than 5 minutes) or email_not_verified' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'identity_already_linked: that sign-in method belongs to another User' })
    @ApiResponse({ status: HttpStatus.TOO_MANY_REQUESTS, description: 'Too many link attempts' })
    public async linkIdentity(@CurrentUser() user: User, @Body() input: LinkIdentityInput): Promise<SignInMethodsDto> {
        await this.accountLinkService.linkAuth0Identity(user, input.idToken);
        const { methods, pending } = await this.accountLinkService.listSignInMethods(user.id);
        return new SignInMethodsDto(methods, pending);
    }

    @Get('verify')
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Verify session and return current user (requires Authorization: Bearer)' })
    @ApiResponse({ status: HttpStatus.OK, description: 'Token verified successfully' })
    @ApiResponse({ status: HttpStatus.UNAUTHORIZED, description: 'Invalid or missing access token' })
    public async verifyToken(@CurrentUser() user: User): Promise<UserDto> {
        if (!user) {
            throw new AuthUnauthorizedException('user_not_found');
        }

        this.logger.info(`Token verified successfully for user: ${user.email}`);

        // Database only, no Auth0 call. GET /auth/identities reports whether the password login is still pending.
        const hasPassword = await this.accountLinkService.hasPasswordLogin(user.id);
        return new UserDto(user, hasPassword);
    }
}
