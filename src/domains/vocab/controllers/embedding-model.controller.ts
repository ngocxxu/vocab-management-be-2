import { Roles, RolesGuard } from '@/auth';
import { Body, Controller, Get, HttpCode, HttpStatus, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { UpdateEmbeddingModelInput } from '../dto/update-embedding-model.input';
import { EmbeddingModelAdminService, EmbeddingModelStatus } from '../services/embedding-model-admin.service';

// Shares the `config` prefix with ConfigController and AiModelCatalogController. It lives in the vocab domain because the embedding
// worker it controls is here.
@Controller('config')
@ApiTags('config')
@ApiBearerAuth()
export class EmbeddingModelController {
    public constructor(private readonly embeddingModelAdminService: EmbeddingModelAdminService) {}

    @Get('embedding')
    @HttpCode(HttpStatus.OK)
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Read the serving embedding model, the target model, and the progress of a build. Admin only.' })
    @ApiResponse({ status: HttpStatus.OK, description: 'Serving and target model, isBuilding, progress {total, pending, failing}, and every registered model.' })
    public async getStatus(): Promise<EmbeddingModelStatus> {
        return this.embeddingModelAdminService.getStatus();
    }

    @Put('embedding')
    @HttpCode(HttpStatus.OK)
    @UseGuards(RolesGuard)
    @Roles([UserRole.ADMIN])
    @ApiOperation({ summary: 'Choose the model to build. Set it to the serving model to cancel a build. Admin only.' })
    @ApiResponse({ status: HttpStatus.OK, description: 'The status after the change.' })
    @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Unknown model key' })
    @ApiResponse({ status: HttpStatus.CONFLICT, description: 'Another admin changed the setting at the same time. Read it again and retry.' })
    public async setTarget(@Body() body: UpdateEmbeddingModelInput): Promise<EmbeddingModelStatus> {
        return this.embeddingModelAdminService.setTarget(body.target);
    }
}
