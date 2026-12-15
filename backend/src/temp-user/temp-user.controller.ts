import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
  ValidationPipe,
  ForbiddenException,
  ParseBoolPipe,
} from '@nestjs/common';
import { TempUserService } from './temp-user.service';
import { CreateTempUserDto } from './dto/create-temp-user.dto';
import { UpdateTempUserTemplateDto } from './dto/update-temp-user-template.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';

@Controller('temp-users')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class TempUserController {
  constructor(private readonly service: TempUserService) {}

  @Get('vendors')
  @Permissions('TEMP_USER.CREATE')
  async getVendors(@Query('projectId') projectId: number, @Request() req) {
    await this.service.assertProjectAccess(req.user, +projectId);
    return this.service.getVendorsForProject(+projectId);
  }

  @Get('work-orders')
  @Permissions('TEMP_USER.CREATE')
  async getWorkOrders(
    @Query('vendorId') vendorId: number,
    @Query('projectId') projectId: number,
    @Request() req,
  ) {
    await this.service.assertProjectAccess(req.user, +projectId);
    return this.service.getWorkOrdersForVendorInProject(+vendorId, +projectId);
  }

  @Get('import-projects')
  @Permissions('TEMP_USER.CREATE')
  importProjects(@Query('projectId') projectId: string, @Request() req) {
    return this.service.importProjects(req.user, +projectId);
  }

  @Get('import-candidates')
  @Permissions('TEMP_USER.CREATE')
  importCandidates(@Query('projectId') projectId: string, @Query('sourceProjectId') sourceId: string, @Request() req) {
    return this.service.importCandidates(req.user, +projectId, +sourceId);
  }

  @Post('match-phone')
  @Permissions('TEMP_USER.CREATE')
  matchPhone(@Body() body: { projectId: number; mobile?: string }, @Request() req) {
    return this.service.matchPhone(req.user, +body.projectId, typeof body.mobile === 'string' ? body.mobile : '');
  }

  @Post()
  @Permissions('TEMP_USER.CREATE')
  create(@Body(new ValidationPipe({ whitelist: true })) dto: CreateTempUserDto, @Request() req) {
    return this.service.create(dto, req.user);
  }

  @Get()
  @Permissions('TEMP_USER.VIEW')
  async findAll(@Query('projectId') projectId: number, @Request() req) {
    await this.service.assertProjectAccess(req.user, +projectId, 'TEMP_USER.VIEW');
    return this.service.getTempUsersInProject(+projectId);
  }

  @Put(':id/suspend')
  @Permissions('TEMP_USER.SUSPEND')
  async suspend(
    @Param('id') id: string,
    @Body('reason') reason: string,
    @Request() req,
  ) {
    await this.service.assertAssignmentAccess(req.user, +id, 'TEMP_USER.SUSPEND');
    await this.service.suspend(+id, reason, req.user.id);
    return { success: true };
  }

  @Put(':id/reactivate')
  @Permissions('TEMP_USER.SUSPEND') // Usually reactivate requires same perm as suspend
  async reactivate(@Param('id') id: string, @Request() req) {
    await this.service.assertAssignmentAccess(req.user, +id, 'TEMP_USER.SUSPEND');
    await this.service.reactivate(+id, req.user.id);
    return { success: true };
  }

  @Put(':id/status')
  @Permissions('TEMP_USER.SUSPEND')
  async updateStatus(
    @Param('id') id: string,
    @Body('isActive', ParseBoolPipe) isActive: boolean,
    @Request() req,
  ) {
    await this.service.assertAssignmentAccess(req.user, +id, 'TEMP_USER.SUSPEND');
    await this.service.updateStatus(+id, isActive, req.user.id);
    return { success: true };
  }

  @Put(':id/reset-password')
  @Permissions('TEMP_USER.CREATE') // Same permission as create usually implies editing
  async resetPassword(@Param('id') id: string, @Body('password') password: string, @Request() req) {
    if (!req.user.roles?.includes('Admin')) {
      throw new ForbiddenException('Only a system admin can reset a shared vendor login');
    }
    await this.service.assertAssignmentAccess(req.user, +id);
    return this.service.adminResetPassword(+id, password);
  }

  @Put(':id/vendor-approval-role')
  @Permissions('TEMP_USER.CREATE')
  async updateVendorApprovalRole(
    @Param('id') id: string,
    @Body('vendorApprovalRoleLevel') vendorApprovalRoleLevel: number,
    @Request() req,
  ) {
    await this.service.assertAssignmentAccess(req.user, +id);
    await this.service.updateVendorApprovalRoleLevel(
      +id,
      +vendorApprovalRoleLevel,
      req.user.id,
    );
    return { success: true };
  }

  @Put(':id/role-template')
  @Permissions('TEMP_USER.CREATE')
  async updateRoleTemplate(
    @Param('id') id: string,
    @Body() dto: UpdateTempUserTemplateDto,
    @Request() req,
  ) {
    await this.service.assertAssignmentAccess(req.user, +id);
    await this.service.updateRoleTemplate(
      +id,
      +dto.tempRoleTemplateId,
      req.user.id,
    );
    return { success: true };
  }
}
