import { Controller, Get, Optional, Param, UseGuards } from '@nestjs/common';
import { ProgressService } from './progress.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { Permissions } from '../auth/permissions.decorator';

@Controller('progress')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ProgressController {
  constructor(private readonly progressService: ProgressService, @Optional() private readonly cache?: RedisCacheService) {}

  @Get('stats/:projectId')
  @Permissions('PROGRESS.DASHBOARD.READ')
  getBurnRateStats(@Param('projectId') projectId: string) {
    const load = () => this.progressService.getBurnRateStats(parseInt(projectId));
    return this.cache?.read('progress', 'burn-rate', [projectId, new Date().toDateString()], 15, load) ?? load();
  }

  @Get('plan-vs-achieved/:projectId')
  @Permissions('PROGRESS.INSIGHTS.READ')
  getPlanVsAchieved(@Param('projectId') projectId: string) {
    return this.progressService.getPlanVsAchieved(parseInt(projectId));
  }

  @Get('insights/:projectId')
  @Permissions('PROGRESS.INSIGHTS.READ')
  getEfficiencyInsights(@Param('projectId') projectId: string) {
    const load = () => this.progressService.getEfficiencyInsights(parseInt(projectId));
    return this.cache?.read('progress', 'insights', projectId, 15, load) ?? load();
  }
}
