import { RolesGuard } from '@/shared';
import { Roles } from '@/shared/decorators';
import { CurrentUser } from '@/shared/decorators/user.decorator';
import { Body, Controller, Get, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { User, UserRole } from '@prisma/client';
import { AdminGradingStateDto, FlagGradingInput } from '../dto';
import { VocabTrainerAdminGradingService } from '../services';

/** Admin grading tools (#67). `userId` is the learner who owns the trainer. Every route is admin-only. */
@Controller('admin/users/:userId/vocab-trainers')
@ApiTags('admin')
@ApiBearerAuth()
export class AdminVocabTrainerGradingController {
    public constructor(private readonly adminGradingService: VocabTrainerAdminGradingService) {}

    @Get(':id/exam/grading')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: "Read the grading state of a learner's latest fill-in-blank submit (Admin only)" })
    @ApiResponse({ status: HttpStatus.OK, type: AdminGradingStateDto })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Vocab trainer not found for this user' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'The trainer has no AI-graded submit' })
    public async getGradingState(@Param('userId') userId: string, @Param('id') id: string): Promise<AdminGradingStateDto> {
        return this.adminGradingService.getState(userId, id);
    }

    @Post(':id/exam/grading/flag')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Flag a graded fill-in-blank result as wrongly graded, with a reason (Admin only)' })
    @ApiResponse({ status: HttpStatus.CREATED, type: AdminGradingStateDto })
    @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Not a fill-in-blank submit, or the reason is missing or too long' })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Vocab trainer not found for this user' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'The submit is not graded now, or it changed while it was flagged' })
    public async flagGrading(@CurrentUser() admin: User, @Param('userId') userId: string, @Param('id') id: string, @Body() input: FlagGradingInput): Promise<AdminGradingStateDto> {
        return this.adminGradingService.flag(admin, userId, id, input);
    }

    @Post(':id/exam/grading/regrade')
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({
        summary: 'Regrade a flagged fill-in-blank submit: stored answers are graded again and the results are replaced. Once per flag. No Pass is counted again (Admin only)',
    })
    @ApiResponse({ status: HttpStatus.CREATED, type: AdminGradingStateDto })
    @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Not a fill-in-blank submit' })
    @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Vocab trainer not found for this user' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'Not flagged, already regraded for this flag, not graded now, or another AI job is running' })
    public async regradeGrading(@Param('userId') userId: string, @Param('id') id: string): Promise<AdminGradingStateDto> {
        return this.adminGradingService.regrade(userId, id);
    }
}
