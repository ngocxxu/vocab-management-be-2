import { UserModule } from '@/domains/identity/user/user.module';
import { Module } from '@nestjs/common';

import { GlobalAuthGuard, RolesGuard } from './guards';
import { Auth0JwksProvider, AuthIdentityService, AuthTokenService, WsAuthService } from './services';

@Module({
    imports: [UserModule],
    providers: [Auth0JwksProvider, AuthIdentityService, AuthTokenService, WsAuthService, GlobalAuthGuard, RolesGuard],
    exports: [AuthIdentityService, AuthTokenService, WsAuthService, GlobalAuthGuard, RolesGuard],
})
export class AuthModule {}
