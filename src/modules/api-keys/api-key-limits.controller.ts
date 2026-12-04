import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User, UserRole } from '../auth/entities/user.entity';
import { ApiKeyLimitsService } from './api-key-limits.service';
import { UpdateApiKeyLimitsDto } from './dto/update-api-key-limits.dto';

@ApiTags('API Keys (Admin)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
@Controller('admin/api-key-limits')
export class ApiKeyLimitsController {
  constructor(private readonly limitsService: ApiKeyLimitsService) {}

  @Get()
  @ApiOperation({
    summary: 'Show the active API key limits and their defaults',
  })
  @ApiResponse({ status: 200, description: 'Limits in force' })
  get() {
    return this.limitsService.getView();
  }

  @Patch()
  @ApiOperation({ summary: 'Change the active API key limits' })
  @ApiResponse({ status: 200, description: 'Limits saved' })
  update(@Body() dto: UpdateApiKeyLimitsDto, @CurrentUser() user: User) {
    return this.limitsService.update(dto, user.id);
  }
}
