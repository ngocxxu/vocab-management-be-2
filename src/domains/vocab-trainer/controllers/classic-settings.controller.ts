import type { ClassicSettings } from '../utils/classic-settings.schema';
import { RolesGuard } from '@/shared';
import { Roles } from '@/shared/decorators';
import { CurrentUser } from '@/shared/decorators/user.decorator';
import { BadRequestException, Body, Controller, Get, HttpStatus, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { User, UserRole } from '@prisma/client';
import { UpdateClassicSettingsInput } from '../dto';
import { ClassicSettingsService } from '../services/classic-settings.service';

@Controller('classic-settings')
@ApiTags('classic-settings')
@ApiBearerAuth()
export class ClassicSettingsController {
    public constructor(private readonly classicSettingsService: ClassicSettingsService) {}

    @Get()
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiOperation({ summary: 'Classic settings of the current user (system defaults for what is not set)' })
    @ApiResponse({ status: HttpStatus.OK })
    public async getSettings(@CurrentUser() user: User): Promise<ClassicSettings> {
        return this.classicSettingsService.getSettings(user.id);
    }

    @Put()
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN, UserRole.MEMBER, UserRole.GUEST])
    @ApiOperation({
        summary: 'Change how the fill-in-the-blank questions of a Classic exam are asked. A saved set built for another direction is built again on the next exam load.',
    })
    @ApiResponse({ status: HttpStatus.OK })
    @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The direction is not SOURCE_TO_TARGET, TARGET_TO_SOURCE or MIXED, or none was sent' })
    public async updateSettings(@Body() input: UpdateClassicSettingsInput, @CurrentUser() user: User): Promise<ClassicSettings> {
        // `direction` wins when both keys are sent.
        const direction = input.direction ?? input.fillInBlankDirection;
        if (!direction) {
            throw new BadRequestException('direction is required');
        }

        return this.classicSettingsService.updateSettings(user.id, direction);
    }
}
