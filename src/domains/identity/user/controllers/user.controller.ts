import { IResponse, LoggerService, RestrictedGuard, RolesGuard } from '@/shared';
import { CurrentUser, Roles } from '@/shared/decorators';
import { Body, Controller, Delete, Get, HttpStatus, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { User, UserRole } from '@prisma/client';

import { UserDto, UserInput, UserLocaleInput } from '../dto';
import { UserPipe } from '../pipes';
import { UserService } from '../services';

@Controller('users')
@ApiTags('user')
@ApiBearerAuth()
export class UserController {
    public constructor(
        private readonly logger: LoggerService,
        private readonly userService: UserService,
    ) {}

    @Get()
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Find users' })
    @ApiResponse({ status: HttpStatus.OK, isArray: true, type: UserDto })
    public async find(): Promise<IResponse<UserDto[]>> {
        return this.userService.find();
    }

    @Get(':id')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Find user by ID' })
    @ApiResponse({ status: HttpStatus.OK, type: UserDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'User not found' })
    public async findOne(@Param('id') id: string): Promise<UserDto> {
        return this.userService.findOne(id);
    }

    @Post()
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @UseGuards(RestrictedGuard)
    @ApiOperation({ summary: 'Create user' })
    @ApiResponse({ status: HttpStatus.CREATED, type: UserDto })
    public async create(@Body(UserPipe) input: UserInput): Promise<UserDto> {
        const user = await this.userService.create(input);
        this.logger.info(`Created new user with ID ${user.id}`);
        return user;
    }

    @Put()
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @UseGuards(RestrictedGuard)
    @ApiOperation({ summary: 'Update user' })
    @ApiResponse({ status: HttpStatus.OK, type: UserDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'User not found' })
    public async update(@Body(UserPipe) updateUserData: UserInput): Promise<UserDto> {
        const user = await this.userService.update(updateUserData);
        this.logger.info(`Updated user with ID ${updateUserData.id}`);

        return user;
    }

    @Delete('me')
    @ApiOperation({ summary: 'Delete current user account (soft delete)' })
    @ApiResponse({ status: HttpStatus.OK, type: UserDto })
    public async deleteSelf(@CurrentUser() user: User): Promise<UserDto> {
        const deletedUser = await this.userService.deleteSelf(user.id);
        this.logger.info(`User deleted own account with ID ${user.id}`);

        return deletedUser;
    }

    @Patch('me/locale')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiOperation({ summary: 'Save the UI language for the signed-in user' })
    @ApiResponse({ status: HttpStatus.OK, type: UserDto })
    @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Unsupported locale' })
    public async updateLocale(@CurrentUser() user: User, @Body() input: UserLocaleInput): Promise<UserDto> {
        return this.userService.updateLocale(user.id, input.locale);
    }
}
