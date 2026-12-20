import { LoggerService, RolesGuard } from '@/shared';
import { CurrentUser, Roles } from '@/shared/decorators';
import { Body, Controller, Delete, Get, HttpStatus, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Prisma, User, UserRole } from '@prisma/client';
import { ConfigDto, ConfigInput } from '../dto';
import { ConfigPipe } from '../pipes';
import { ConfigService } from '../services';

@Controller('config')
@ApiTags('config')
@ApiBearerAuth()
export class ConfigController {
    public constructor(
        private readonly logger: LoggerService,
        private readonly configService: ConfigService,
    ) {}

    @Get('system')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Get many system configs in one call. Keys not set return null.' })
    @ApiQuery({ name: 'keys', description: 'Comma-separated config keys, at most 20', example: 'ai.provider,ai.model' })
    @ApiResponse({ status: HttpStatus.OK, description: 'Map of key to stored value, or null when unset' })
    public async getSystemConfigs(@Query('keys') keys: string | undefined): Promise<Record<string, unknown>> {
        return this.configService.getSystemConfigs(keys);
    }

    @Get('system/:key')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Get system config by key' })
    @ApiResponse({ status: HttpStatus.OK, type: ConfigDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'System config not found' })
    public async getSystemConfig(@Param('key') key: string): Promise<ConfigDto> {
        return this.configService.getSystemConfig(key);
    }

    @Put('system/:key')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Update system config by key' })
    @ApiResponse({ status: HttpStatus.OK, type: ConfigDto })
    public async setSystemConfig(@Param('key') key: string, @Body(ConfigPipe) input: ConfigInput): Promise<ConfigDto> {
        const value: Prisma.InputJsonValue = input.value as Prisma.InputJsonValue;
        const config = await this.configService.setSystemConfig(key, value);
        this.logger.info(`Updated system config with key "${key}"`);
        return config;
    }

    @Delete('system/:key')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Delete system config by key' })
    @ApiResponse({ status: HttpStatus.OK, type: ConfigDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'System config not found' })
    public async deleteSystemConfig(@Param('key') key: string): Promise<ConfigDto> {
        const config = await this.configService.deleteSystemConfig(key);
        this.logger.info(`Deleted system config with key "${key}"`);
        return config;
    }

    @Get('user/:key')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiOperation({ summary: 'Get user config by key' })
    @ApiResponse({ status: HttpStatus.OK, type: ConfigDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'User config not found' })
    public async getUserConfig(@CurrentUser() userParam: User, @Param('key') keyParam: string): Promise<ConfigDto> {
        const user: User = userParam;
        const userId: string = user.id;
        const key: string = keyParam;
        return this.configService.getUserConfig(userId, key);
    }

    @Put('user/:key')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiOperation({ summary: 'Update user config by key' })
    @ApiResponse({ status: HttpStatus.OK, type: ConfigDto })
    public async setUserConfig(@CurrentUser() userParam: User, @Param('key') key: string, @Body(ConfigPipe) input: ConfigInput): Promise<ConfigDto> {
        const user: User = userParam;
        const userId: string = user.id;
        const value: Prisma.InputJsonValue = input.value as Prisma.InputJsonValue;
        const config = await this.configService.setUserConfig(userId, key, value);
        this.logger.info(`Updated user config with key "${key}" for user ${userId}`);
        return config;
    }

    @Delete('user/:key')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiOperation({ summary: 'Delete user config by key' })
    @ApiResponse({ status: HttpStatus.OK, type: ConfigDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'User config not found' })
    public async deleteUserConfig(@CurrentUser() userParam: User, @Param('key') keyParam: string): Promise<ConfigDto> {
        const user: User = userParam;
        const userId: string = user.id;
        const key: string = keyParam;
        const config = await this.configService.deleteUserConfig(userId, key);
        this.logger.info(`Deleted user config with key "${key}" for user ${userId}`);
        return config;
    }
}
