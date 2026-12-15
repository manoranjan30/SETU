import {
  Controller,
  Get,
  Query,
  Request,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';
import { PendingTasksService } from './pending-tasks.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { assertVendorProject } from '../temp-user/vendor-request-project';

@UseGuards(JwtAuthGuard)
@Controller('pending-tasks')
export class PendingTasksController {
  constructor(private readonly service: PendingTasksService) {}

  @Get('my')
  getMyPendingTasks(@Query('projectId') projectId: string, @Request() req) {
    const userId = req.user.userId || req.user.id;
    const pId = projectId ? parseInt(projectId, 10) : undefined;
    if (req.user.isTempUser) {
      if (!projectId) return this.service.getVendorPendingTasks(userId, req.user.project_ids);
      assertVendorProject(req.user, pId as number);
    }
    return this.service.getPendingTasks(userId, pId);
  }
}
