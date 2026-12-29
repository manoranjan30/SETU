import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Param,
  ParseIntPipe,
  Request,
  Patch,
  Delete,
  Res,
  UseInterceptors,
  UploadedFile,
  Query,
  UseGuards,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { PlanningService } from './planning.service';
import { WoAiMappingService } from './wo-ai-mapping.service';
import { PlanningBasis } from './entities/boq-activity-plan.entity';
import { MappingType } from './entities/wo-activity-plan.entity';
import { ScheduleVersionService } from './schedule-version.service';
import { ImportExportService } from './import-export.service';
import { LookAheadDto } from './dto/look-ahead.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProjectContextGuard } from '../projects/guards/project-context.guard';
import { ProjectAssignmentGuard } from '../projects/guards/project-assignment.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { Permissions } from '../auth/permissions.decorator';
import { Auditable } from '../audit/auditable.decorator';
import { ReleaseStrategyService } from './release-strategy.service';
import { ApprovalContextDto, ReleaseStrategyDto } from './dto/release-strategy.dto';
import { TowerProgressService } from './tower-progress.service';
import { BuildingLineCoordinateService } from './building-line-coordinate.service';
import { IssueTrackerService } from './issue-tracker.service';
import { SmartDistributeService } from './smart-distribute.service';
import {
  AddDeptToFlowDto,
  CloseIssueTrackerIssueDto,
  CoordinatorCloseStepDto,
  CreateIssueTrackerIssueDto,
  CreateIssueTrackerTagDto,
  ReorderDepartmentsDto,
  ReorderFlowDto,
  RespondIssueTrackerStepDto,
  SetDeptProjectConfigDto,
  UpdateCommitmentDateDto,
  UpdateIssueDto,
  UpdateIssuePriorityDto,
  UpsertGlobalDepartmentDto,
} from './dto/issue-tracker.dto';

@Controller('planning')
@UseGuards(
  JwtAuthGuard,
  ProjectContextGuard,
  ProjectAssignmentGuard,
  PermissionsGuard,
)
export class PlanningController {
  constructor(
    private readonly planningService: PlanningService,
    private readonly versionService: ScheduleVersionService,
    private readonly importService: ImportExportService,
    private readonly releaseStrategyService: ReleaseStrategyService,
    private readonly towerProgressService: TowerProgressService,
    private readonly buildingLineCoordinateService: BuildingLineCoordinateService,
    private readonly issueTrackerService: IssueTrackerService,
    private readonly smartDistributeService: SmartDistributeService,
    private readonly woAi:WoAiMappingService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  // ── Tower Lens — 3D progress visualization ────────────────────────────────

  /// Returns per-floor aggregated progress data for all towers in a project.
  /// Single optimized endpoint used by the mobile Tower Lens feature.
  @Get(':projectId/tower-progress')
  @Permissions('PLANNING.MATRIX.READ')
  async getTowerProgress(
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    const load = () => this.towerProgressService.getTowerProgress(projectId);
    return this.cache?.read('planning', 'tower-progress', [projectId, new Date().toDateString()], 15, load) ?? load();
  }

  @Get(':projectId/release-strategies')
  @Permissions('RELEASE_STRATEGY.READ')
  getReleaseStrategies(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('status') status?: string,
    @Query('moduleCode') moduleCode?: string,
    @Query('processCode') processCode?: string,
    @Query('search') search?: string,
  ) {
    return this.releaseStrategyService.listStrategies(projectId, {
      status,
      moduleCode,
      processCode,
      search,
    });
  }

  @Post(':projectId/release-strategies')
  @Permissions('RELEASE_STRATEGY.WRITE')
  createReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: ReleaseStrategyDto,
    @Request() req,
  ) {
    return this.releaseStrategyService.createStrategy(projectId, body, req.user?.id);
  }

  @Get(':projectId/release-strategies/:id')
  @Permissions('RELEASE_STRATEGY.READ')
  getReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.releaseStrategyService.getStrategy(projectId, id);
  }

  @Put(':projectId/release-strategies/:id')
  @Permissions('RELEASE_STRATEGY.WRITE')
  updateReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReleaseStrategyDto,
    @Request() req,
  ) {
    return this.releaseStrategyService.updateStrategy(projectId, id, body, req.user?.id);
  }

  @Delete(':projectId/release-strategies/:id')
  @Permissions('RELEASE_STRATEGY.WRITE')
  deleteReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.releaseStrategyService.deleteStrategy(projectId, id);
  }

  @Post(':projectId/release-strategies/:id/clone')
  @Permissions('RELEASE_STRATEGY.WRITE')
  cloneReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Request() req,
  ) {
    return this.releaseStrategyService.cloneStrategy(projectId, id, req.user?.id);
  }

  @Post(':projectId/release-strategies/:id/activate')
  @Permissions('RELEASE_STRATEGY.ACTIVATE')
  activateReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Request() req,
  ) {
    return this.releaseStrategyService.activateStrategy(projectId, id, req.user?.id);
  }

  @Post(':projectId/release-strategies/:id/deactivate')
  @Permissions('RELEASE_STRATEGY.ACTIVATE')
  deactivateReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.releaseStrategyService.deactivateStrategy(projectId, id);
  }

  @Post(':projectId/release-strategies/:id/simulate')
  @Permissions('RELEASE_STRATEGY.SIMULATE')
  simulateReleaseStrategy(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ApprovalContextDto,
  ) {
    return this.releaseStrategyService.simulateStrategy(projectId, id, body);
  }

  @Get(':projectId/release-strategy-actors')
  @Permissions('RELEASE_STRATEGY.READ')
  getReleaseStrategyActors(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.releaseStrategyService.getEligibleActors(projectId);
  }

  @Get(':projectId/release-strategy-actor-directory')
  @Permissions('RELEASE_STRATEGY.READ')
  getReleaseStrategyActorDirectory(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.releaseStrategyService.getApprovalDirectory(projectId);
  }

  @Get(':projectId/release-strategy-conflicts')
  @Permissions('RELEASE_STRATEGY.READ')
  getReleaseStrategyConflicts(
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.releaseStrategyService.getConflicts(projectId);
  }

  @Get(':projectId/building-line-coordinates')
  @Permissions('PLANNING.MATRIX.READ')
  getBuildingLineCoordinates(
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.buildingLineCoordinateService.getStructure(projectId);
  }

  @Put(':projectId/building-line-coordinates/:epsNodeId')
  @Permissions('PLANNING.MATRIX.UPDATE')
  updateBuildingLineCoordinate(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('epsNodeId', ParseIntPipe) epsNodeId: number,
    @Body()
    body: {
      coordinatesText?: string | null;
      heightMeters?: number | null;
      customFeatures?: any[] | null;
      structureSnapshot?: any;
    },
    @Request() req,
  ) {
    return this.buildingLineCoordinateService.upsertCoordinate(
      projectId,
      epsNodeId,
      body,
      req.user?.id,
    );
  }

  @Post('release-engine/resolve-strategy')
  @Permissions('RELEASE_STRATEGY.SIMULATE')
  resolveStrategy(@Body() body: ApprovalContextDto) {
    return this.releaseStrategyService.resolveStrategy(body.projectId, body);
  }

  // ─── Issue Tracker: Users ──────────────────────────────────────────────────
  @Get(':projectId/issue-tracker/users')
  listIssueTrackerUsers(@Param('projectId', ParseIntPipe) _projectId: number) {
    return this.issueTrackerService.listUsers();
  }

  // ─── Issue Tracker: Project Dept Config ───────────────────────────────────
  @Get(':projectId/issue-tracker/dept-config')
  listDeptConfig(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.issueTrackerService.listDeptConfig(projectId);
  }

  @Post(':projectId/issue-tracker/dept-config')
  @Permissions('PLANNING.MATRIX.UPDATE')
  setDeptConfig(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: SetDeptProjectConfigDto,
  ) {
    return this.issueTrackerService.setDeptConfig(projectId, body);
  }

  @Delete(':projectId/issue-tracker/dept-config/:configId')
  @Permissions('PLANNING.MATRIX.UPDATE')
  removeDeptConfig(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('configId', ParseIntPipe) configId: number,
  ) {
    return this.issueTrackerService.removeDeptConfig(projectId, configId);
  }

  // ─── Issue Tracker: Tags ───────────────────────────────────────────────────
  @Get(':projectId/issue-tracker/tags')
  listIssueTrackerTags(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.issueTrackerService.listTags(projectId);
  }

  @Post(':projectId/issue-tracker/tags')
  @Permissions('PLANNING.MATRIX.UPDATE')
  createIssueTrackerTag(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: CreateIssueTrackerTagDto,
  ) {
    return this.issueTrackerService.createTag(projectId, body);
  }

  @Post(':projectId/issue-tracker/tags/copy-from-project')
  @Permissions('PLANNING.MATRIX.UPDATE')
  copyIssueTrackerTags(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body('sourceProjectId', ParseIntPipe) sourceProjectId: number,
  ) {
    return this.issueTrackerService.copyTagsFromProject(projectId, sourceProjectId);
  }

  @Put(':projectId/issue-tracker/tags/:id')
  @Permissions('PLANNING.MATRIX.UPDATE')
  updateIssueTrackerTag(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CreateIssueTrackerTagDto,
  ) {
    return this.issueTrackerService.updateTag(projectId, id, body);
  }

  // ─── Issue Tracker: Issues ─────────────────────────────────────────────────
  @Get(':projectId/issue-tracker/issues')
  listIssueTrackerIssues(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('scope') scope: string,
    @Query('status') status: string,
    @Query('priority') priority: string,
    @Query('departmentId') departmentId: string,
    @Request() req,
  ) {
    return this.issueTrackerService.listIssues(
      projectId, req.user, scope, status, priority,
      departmentId ? parseInt(departmentId) : undefined,
    );
  }

  @Get(':projectId/issue-tracker/issues/:id')
  getIssueTrackerIssue(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Request() req,
  ) {
    return this.issueTrackerService.getIssueDetail(projectId, id, req.user);
  }

  @Post(':projectId/issue-tracker/issues')
  createIssueTrackerIssue(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: CreateIssueTrackerIssueDto,
    @Request() req,
  ) {
    return this.issueTrackerService.createIssue(projectId, body, req.user);
  }

  @Patch(':projectId/issue-tracker/issues/:id')
  updateIssueTrackerIssue(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateIssueDto,
    @Request() req,
  ) {
    return this.issueTrackerService.updateIssue(projectId, id, body, req.user);
  }

  @Patch(':projectId/issue-tracker/issues/:id/priority')
  updateIssueTrackerPriority(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateIssuePriorityDto,
    @Request() req,
  ) {
    return this.issueTrackerService.updatePriority(projectId, id, body, req.user);
  }

  @Post(':projectId/issue-tracker/issues/:id/respond')
  respondIssueTrackerIssue(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: RespondIssueTrackerStepDto,
    @Request() req,
  ) {
    return this.issueTrackerService.respondToIssue(projectId, id, body, req.user);
  }

  @Post(':projectId/issue-tracker/issues/:id/coordinator-close')
  coordinatorCloseIssueStep(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CoordinatorCloseStepDto,
    @Request() req,
  ) {
    return this.issueTrackerService.coordinatorCloseStep(projectId, id, body, req.user);
  }

  @Post(':projectId/issue-tracker/issues/:id/update-commitment')
  updateIssueCommitmentDate(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateCommitmentDateDto,
    @Request() req,
  ) {
    return this.issueTrackerService.updateCommitmentDate(projectId, id, body, req.user);
  }

  @Post(':projectId/issue-tracker/issues/:id/close')
  closeIssueTrackerIssue(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CloseIssueTrackerIssueDto,
    @Request() req,
  ) {
    return this.issueTrackerService.closeIssue(projectId, id, body, req.user);
  }

  // ─── Issue Tracker: Flow Editing ──────────────────────────────────────────
  @Post(':projectId/issue-tracker/issues/:id/flow/add-dept')
  addDeptToIssueFlow(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AddDeptToFlowDto,
    @Request() req,
  ) {
    return this.issueTrackerService.addDeptToFlow(projectId, id, body, req.user);
  }

  @Delete(':projectId/issue-tracker/issues/:id/flow/step/:stepId')
  removeDeptFromIssueFlow(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Param('stepId', ParseIntPipe) stepId: number,
    @Request() req,
  ) {
    return this.issueTrackerService.removeDeptFromFlow(projectId, id, stepId, req.user);
  }

  @Patch(':projectId/issue-tracker/issues/:id/flow/reorder')
  reorderIssueFlow(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReorderFlowDto,
    @Request() req,
  ) {
    return this.issueTrackerService.reorderFlow(projectId, id, body, req.user);
  }

  // ─── Issue Tracker: Kanban ─────────────────────────────────────────────────
  @Get(':projectId/issue-tracker/kanban')
  getIssueTrackerKanban(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Request() req,
  ) {
    return this.issueTrackerService.getKanban(projectId, req.user);
  }

  // ─── Issue Tracker: Activity Log ──────────────────────────────────────────
  @Get(':projectId/issue-tracker/issues/:id/activity')
  getIssueActivity(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.issueTrackerService.getActivityLog(projectId, id);
  }

  // ─── Issue Tracker: Attachments ───────────────────────────────────────────
  @Get(':projectId/issue-tracker/issues/:id/attachments')
  listIssueAttachments(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.issueTrackerService.listAttachments(projectId, id);
  }

  @Delete(':projectId/issue-tracker/issues/:id/attachments/:aid')
  deleteIssueAttachment(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('id', ParseIntPipe) id: number,
    @Param('aid', ParseIntPipe) aid: number,
    @Request() req,
  ) {
    return this.issueTrackerService.removeAttachment(projectId, id, aid, req.user);
  }

  // ─── Issue Tracker: Notifications ─────────────────────────────────────────
  @Get(':projectId/issue-tracker/notifications')
  getMyIssueNotifications(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Request() req,
  ) {
    return this.issueTrackerService.getMyNotifications(projectId, req.user);
  }

  @Patch(':projectId/issue-tracker/notifications/read-all')
  markAllNotificationsRead(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Request() req,
  ) {
    return this.issueTrackerService.markAllNotificationsRead(projectId, req.user);
  }

  @Patch(':projectId/issue-tracker/notifications/:nid/read')
  markNotificationRead(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('nid', ParseIntPipe) nid: number,
    @Request() req,
  ) {
    return this.issueTrackerService.markNotificationRead(projectId, nid, req.user);
  }

  @Get(':projectId/matrix')
  @Permissions('PLANNING.MATRIX.READ')
  async getMatrix(@Param('projectId') projectId: string) {
    const load = () => this.planningService.getProjectPlanningMatrix(parseInt(projectId));
    return this.cache?.liveRead('planning-matrix', projectId, load) ?? load();
  }

  @Get('mapper/boq/:projectId')
  @Permissions('PLANNING.MATRIX.READ')
  async getMapperBoq(@Param('projectId') projectId: string) {
    return this.planningService.getUnmappedBoqItems(parseInt(projectId));
  }

  @Get(':projectId/stats')
  @Permissions('PLANNING.MATRIX.READ')
  async getStats(@Param('projectId', ParseIntPipe) projectId: number) {
    const load = () => this.planningService.getPlanningStats(projectId);
    return this.cache?.read('planning', 'stats', projectId, 15, load) ?? load();
  }

  @Get(':projectId/unlinked-activities')
  @Permissions('PLANNING.MATRIX.READ')
  async getUnlinkedActivities(
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.planningService.getUnlinkedActivities(projectId);
  }

  @Get(':projectId/gap-analysis')
  @Permissions('PLANNING.ANALYSIS.READ')
  async getGapAnalysis(@Param('projectId', ParseIntPipe) projectId: number) {
    const load = () => this.planningService.getGapAnalysis(projectId);
    return this.cache?.read('planning', 'gap-analysis', projectId, 15, load) ?? load();
  }

  @Get(':projectId/schedule-tree')
  @Permissions('PLANNING.MATRIX.READ')
  async getScheduleTreeForProject(@Param('projectId', ParseIntPipe) projectId: number) {
    const load = () => this.planningService.getScheduleTreeForProject(projectId);
    return this.cache?.read('planning', 'schedule-tree', projectId, 30, load) ?? load();
  }

  @Get(':projectId/execution-ready')
  @Permissions('PLANNING.MATRIX.READ')
  async getExecutionReadyActivities(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('wbsNodeId') wbsNodeId?: string,
  ) {
    return this.planningService.findActivitiesWithBoq(
      projectId,
      wbsNodeId ? parseInt(wbsNodeId) : undefined,
    );
  }

  @Get(':projectId/execution-ready/by-node')
  @Permissions('PLANNING.MATRIX.READ')
  async getExecutionReadyByNode(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('nodeIds') nodeIds: string | undefined,
    @Res() res: Response,
  ) {
    let ids: number[] | undefined;
    if (nodeIds !== undefined) {
      if (typeof nodeIds !== 'string' || !/^\d+(,\d+)*$/.test(nodeIds))
        throw new BadRequestException('Expected comma-separated node IDs.');
      ids = [...new Set(nodeIds.split(',').map(Number))];
      if (ids.some(id => !Number.isSafeInteger(id) || id < 1))
        throw new BadRequestException('Invalid node ID.');
    }
    const nodes = await this.planningService.executionReadyByNode(projectId, ids);
    // generatedAt describes the download, not the version of its work packages.
    const content = JSON.stringify({ projectId, nodes });
    const digest = createHash('sha256').update(content).digest('base64url');
    res.set('ETag', `W/"${digest}"`).set('Cache-Control', 'private, no-cache');
    res.vary('Accept-Encoding');
    if (res.req.fresh) return res.status(304).end();
    const body = content.slice(0, -1) + `,"generatedAt":"${new Date().toISOString()}"}`;
    res.type('json');
    if (body.length >= 1024 && res.req.acceptsEncodings('gzip', 'identity') === 'gzip') {
      const compressed = await promisify(gzip)(body, { level: 3 });
      return res.set('Content-Encoding', 'gzip').send(compressed);
    }
    return res.send(body);
  }

  @Post('distribute')
  @Permissions('PLANNING.MATRIX.UPDATE')
  async distributeBoq(
    @Body('boqItemId') boqItemId: number,
    @Body('activityId') activityId: number,
    @Body('quantity') quantity: number,
    @Body('basis') basis?: PlanningBasis,
    @Body('boqSubItemId') boqSubItemId?: number,
    @Body('measurementId') measurementId?: number,
  ) {
    return this.planningService.distributeBoqToActivity(
      boqItemId,
      activityId,
      quantity,
      basis,
      undefined, // mappingType default
      undefined, // mappingRules default
      boqSubItemId,
      measurementId,
    );
  }

  @Post('distribute-wo')
  @Permissions('PLANNING.MATRIX.UPDATE')
  async distributeWoItem(
    @Body('workOrderItemId') workOrderItemId: number,
    @Body('activityId') activityId: number,
    @Body('quantity') quantity: number,
    @Body('mappingType') mappingType?: MappingType,
    @Body('mappingRules') mappingRules?: Record<string, unknown>,
    @Request() req?,
  ) {
    return this.planningService.distributeWoItemToActivity(
      workOrderItemId,
      activityId,
      quantity,
      {
        mappingType,
        mappingRules,
        createdBy:
          req?.user?.username ||
          req?.user?.email ||
          String(req?.user?.id || 'system'),
      },
    );
  }

  @Post('unlink')
  @Permissions('PLANNING.MATRIX.UPDATE')
  async unlinkBoq(
    @Body('boqItemId') boqItemId: number,
    @Body('boqSubItemId') boqSubItemId?: number,
    @Body('measurementId') measurementId?: number,
  ) {
    return this.planningService.unlinkBoq(
      boqItemId,
      boqSubItemId,
      measurementId,
    );
  }

  @Post('unlink-wo')
  @Permissions('PLANNING.MATRIX.UPDATE')
  async unlinkWoItem(@Body('workOrderItemId') workOrderItemId: number) {
    return this.planningService.unlinkWoItem(workOrderItemId);
  }

  @Get(':projectId/recovery')
  @Permissions('PLANNING.ANALYSIS.READ')
  async getRecoveryPlans(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.planningService.getRecoveryPlans(projectId);
  }

  @Post('recovery')
  @Permissions('PLANNING.RECOVERY.MANAGE')
  async createRecoveryPlan(@Body() body: any) {
    return this.planningService.createRecoveryPlan(body);
  }

  @Post('measurements')
  @Permissions('EXECUTION.ENTRY.CREATE')
  @Auditable('PROGRESS', 'RECORD_PROGRESS')
  async recordProgress(@Body() body: any) {
    return this.planningService.recordProgress(body);
  }

  @Post('activities/:activityId/complete')
  @Permissions('EXECUTION.ENTRY.UPDATE')
  @Auditable('SCHEDULE', 'COMPLETE_ACTIVITY', 'activityId')
  async completeActivity(
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.planningService.completeActivity(activityId);
  }

  @Post('distribute-schedule')
  @Permissions('PLANNING.MATRIX.UPDATE')
  @Auditable('SCHEDULE', 'DISTRIBUTE_ACTIVITIES')
  async distributeSchedule(
    @Body() body: { activityIds: number[]; targetEpsIds: number[] },
    @Request() req,
  ) {
    return this.planningService.distributeActivitiesToEps(
      body.activityIds,
      body.targetEpsIds,
      req.user,
    );
  }

  @Post('undistribute-schedule')
  @Permissions('PLANNING.MATRIX.UPDATE')
  @Auditable('SCHEDULE', 'UNDISTRIBUTE_ACTIVITIES')
  undistributeSchedule(
    @Body() body: { activityIds: number[]; targetEpsIds: number[] },
    @Request() req: any,
  ) {
    return this.planningService.undistributeActivities(
      body.activityIds,
      body.targetEpsIds,
      req.user,
    );
  }

  @Get(':projectId/distribution-matrix/export')
  @Permissions('PLANNING.MATRIX.READ')
  async exportDistributionMatrix(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('mode') mode: 'linked' | 'template' = 'template',
    @Res() res: Response,
  ) {
    const effectiveMode = mode === 'linked' ? 'linked' : 'template';
    const buffer = await this.planningService.exportDistributionMatrixCsv(
      projectId,
      effectiveMode,
    );
    const suffix = effectiveMode === 'linked' ? 'linked' : 'template';
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="schedule_distribution_${projectId}_${suffix}.csv"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }

  @Post(':projectId/distribution-matrix/import/preview')
  @Permissions('PLANNING.MATRIX.UPDATE')
  @UseInterceptors(FileInterceptor('file'))
  async previewDistributionMatrixImport(
    @Param('projectId', ParseIntPipe) projectId: number,
    @UploadedFile() file: Express.Multer.File,
    @Body('mapping') mappingRaw?: string,
  ): Promise<any> {
    if (!file) throw new BadRequestException('File is required');
    let mapping: Record<string, string> | undefined;
    if (mappingRaw) {
      try {
        mapping = JSON.parse(mappingRaw);
      } catch {
        throw new BadRequestException('Invalid column mapping payload');
      }
    }
    return this.planningService.previewDistributionImport(
      projectId,
      file.buffer,
      mapping,
    );
  }

  @Post(':projectId/distribution-matrix/import/commit')
  @Permissions('PLANNING.MATRIX.UPDATE')
  async commitDistributionMatrixImport(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: { data: any[] },
    @Request() req: any,
  ): Promise<any> {
    return this.planningService.commitDistributionImport(
      projectId,
      body.data || [],
      req.user,
    );
  }

  @Get(':projectId/wo-mapper/export')
  @Permissions('PLANNING.MATRIX.READ')
  async exportWoMapperMatrix(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Res() res: Response,
  ) {
    const buffer = await this.planningService.exportWoMapperMatrixWorkbook(
      projectId,
    );
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="wo_qty_mapper_${projectId}_matrix.xlsx"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }

  @Get(':projectId/wo-mapper/mappings')
  @Permissions('PLANNING.MATRIX.READ')
  async getWoMapperMappings(
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.planningService.getWoMapperMappings(projectId);
  }
  @Get(':projectId/wo-mapper/ai/catalog')
  @Permissions('PLANNING.MATRIX.AI')
  aiCatalog(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any){return this.woAi.catalog(projectId,req.user);}
  @Get(':projectId/wo-mapper/ai/limits')
  @Permissions('PLANNING.MATRIX.AI')
  aiLimits(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any){return this.woAi.limits(projectId,req.user);}
  @Post(':projectId/wo-mapper/ai/discover-confident')
  @Permissions('PLANNING.MATRIX.AI')
  aiDiscoverConfident(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Body() scope:{blockKey?:string;towerKey?:string;floor?:string;workOrder?:string}){return this.woAi.discoverConfident(projectId,req.user,scope);}
  @Post(':projectId/wo-mapper/ai/resolve-recommendations')
  @Permissions('PLANNING.MATRIX.AI')
  aiResolveRecommendations(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Body() scope:{blockKey?:string;towerKey?:string;floor?:string;workOrder?:string}){return this.woAi.resolveQueuedRecommendations(projectId,req.user,scope);}
  @Post(':projectId/wo-mapper/ai/queue')
  @Permissions('PLANNING.MATRIX.AI')
  aiQueue(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Body('ids') ids:number[],@Body('action') action:'defer'|'retry'){return this.woAi.updateQueue(projectId,req.user,ids,action);}
  @Post(':projectId/wo-mapper/ai/suggest')
  @Permissions('PLANNING.MATRIX.AI')
  aiSuggest(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Body('ids') ids:number[],@Body('requestId') requestId?:string){return this.woAi.suggest(projectId,req.user,ids,requestId);}
  @Get(':projectId/wo-mapper/ai/block-run')
  @Permissions('PLANNING.MATRIX.AI')
  aiBlockRun(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any){return this.woAi.blockRunStatus(projectId,req.user);}
  @Post(':projectId/wo-mapper/ai/block-run')
  @Permissions('PLANNING.MATRIX.AI')
  aiStartBlockRun(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Body() scope: Parameters<WoAiMappingService['startBlockRun']>[2]){return this.woAi.startBlockRun(projectId,req.user,scope);}
  @Post(':projectId/wo-mapper/ai/block-run/:runId/control')
  @Permissions('PLANNING.MATRIX.AI')
  aiControlBlockRun(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Param('runId') runId:string,@Body('action') action:'pause'|'resume'){return this.woAi.controlBlockRun(projectId,req.user,runId,action);}
  @Get(':projectId/wo-mapper/ai/trace/:requestId')
  @Permissions('PLANNING.MATRIX.AI')
  aiTrace(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Param('requestId') requestId:string){return this.woAi.trace(projectId,req.user,requestId);}
  @Post(':projectId/wo-mapper/ai/confirm')
  @Permissions('PLANNING.MATRIX.AI')
  @Auditable('PLANNING','CONFIRM_AI_WO_MAPPING','projectId')
  aiConfirm(@Param('projectId',ParseIntPipe) projectId:number,@Request() req:any,@Body('rows') rows:any[]){return this.woAi.confirm(projectId,req.user,rows);}

  @Post(':projectId/wo-mapper/import/preview')
  @Permissions('PLANNING.MATRIX.UPDATE')
  @UseInterceptors(FileInterceptor('file'))
  async previewWoMapperImport(
    @Param('projectId', ParseIntPipe) projectId: number,
    @UploadedFile() file: Express.Multer.File,
    @Body('mapping') mappingRaw?: string,
  ): Promise<any> {
    if (!file) throw new BadRequestException('File is required');
    let mapping: Record<string, string> | undefined;
    if (mappingRaw) {
      try {
        mapping = JSON.parse(mappingRaw);
      } catch {
        throw new BadRequestException('Invalid column mapping payload');
      }
    }
    return this.planningService.previewWoMapperImport(
      projectId,
      file.buffer,
      mapping,
    );
  }

  @Post(':projectId/wo-mapper/import/commit')
  @Permissions('PLANNING.MATRIX.UPDATE')
  async commitWoMapperImport(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: { data: any[] },
  ): Promise<any> {
    return this.planningService.commitWoMapperImport(projectId, body.data || []);
  }

  @Get('activities/repair-links')
  @Permissions('ADMIN.SETTINGS.MANAGE')
  async repairLinks() {
    return this.planningService.repairDistributedActivitiesV6();
  }

  @Get('debug/:projectId')
  @Permissions('ADMIN.SETTINGS.MANAGE')
  async debugProject(@Param('projectId') projectId: string) {
    return this.planningService.debugProjectActivities(+projectId);
  }

  @Get(':projectId/distribution-matrix')
  @Permissions('PLANNING.MATRIX.READ')
  async getDistributionMatrix(@Param('projectId') projectId: string) {
    return this.planningService.getDistributionMatrix(+projectId);
  }

  @Get(':projectId/relationships')
  @Permissions('PLANNING.MATRIX.READ')
  async getRelationships(@Param('projectId') projectId: string) {
    return this.planningService.getProjectRelationships(+projectId);
  }

  @Get('debug/activity/:name')
  async debugActivityByName(@Param('name') name: string) {
    return this.planningService.findActivityByName(name);
  }

  @Get('debug/search-eps/:name')
  async searchEps(@Param('name') name: string) {
    return this.planningService.searchEps(name);
  }

  @Post(':projectId/versions')
  @Permissions('SCHEDULE.VERSION.CREATE')
  createVersion(
    @Param('projectId') projectId: string,
    @Body() body: { code: string; type: string; sourceVersionId?: number },
  ) {
    // Map string to enum manually or use pipe. keeping simple for now
    return this.versionService.createVersion(
      +projectId,
      body.code,
      body.type as any,
      body.sourceVersionId,
    );
  }

  @Get(':projectId/versions')
  @Permissions('SCHEDULE.VERSION.READ')
  getVersions(@Param('projectId') projectId: string) {
    return this.versionService.getVersions(+projectId);
  }

  @Get('versions/:versionId/activities')
  @Permissions('SCHEDULE.VERSION.READ')
  getVersionActivities(@Param('versionId') versionId: string) {
    return this.versionService.getVersionActivities(+versionId);
  }

  @Get('versions/:versionId/relationships')
  @Permissions('SCHEDULE.VERSION.READ')
  getVersionRelationships(@Param('versionId', ParseIntPipe) versionId: number) {
    return this.versionService.getVersionRelationships(versionId);
  }

  @Delete(':projectId/versions/:versionId')
  @Permissions('SCHEDULE.VERSION.DELETE')
  deleteVersion(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('versionId', ParseIntPipe) versionId: number,
  ) {
    return this.versionService.deleteVersion(projectId, versionId);
  }

  @Patch('versions/:versionId/activities/:activityId')
  @Permissions('SCHEDULE.VERSION.UPDATE')
  updateVersionActivity(
    @Param('versionId') versionId: string,
    @Param('activityId') activityId: string,
    @Body()
    body: {
      startDate?: Date;
      finishDate?: Date;
      actualStart?: Date;
      actualFinish?: Date;
    },
  ) {
    return this.versionService.updateActivityDate(
      +versionId,
      +activityId,
      body.startDate,
      body.finishDate,
      body.actualStart,
      body.actualFinish,
    );
  }

  @Post('versions/:versionId/activities')
  @Permissions('SCHEDULE.VERSION.UPDATE')
  addManualVersionActivity(
    @Param('versionId', ParseIntPipe) versionId: number,
    @Body()
    body: {
      targetWbsNodeId: number;
      selectedActivityId?: number;
      activityCode?: string;
      activityName: string;
      startDate?: string | Date | null;
      finishDate?: string | Date | null;
      duration?: number;
      remarks?: string;
      createdBy?: string;
      predecessorActivityId?: number | null;
      relationshipType?: string;
      lagDays?: number | null;
    },
  ) {
    return this.versionService.addManualActivity(versionId, body);
  }

  @Put('versions/:versionId/activities/:activityId/manual')
  @Permissions('SCHEDULE.VERSION.UPDATE')
  updateManualVersionActivity(
    @Param('versionId', ParseIntPipe) versionId: number,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body()
    body: {
      targetWbsNodeId: number;
      activityCode?: string;
      activityName: string;
      startDate?: string | Date | null;
      finishDate?: string | Date | null;
      duration?: number;
      remarks?: string;
      predecessorActivityId?: number | null;
      relationshipType?: string;
      lagDays?: number | null;
    },
  ) {
    return this.versionService.updateManualActivity(versionId, activityId, body);
  }

  @Delete('versions/:versionId/activities/:activityId/manual')
  @Permissions('SCHEDULE.VERSION.UPDATE')
  deleteManualVersionActivity(
    @Param('versionId', ParseIntPipe) versionId: number,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.versionService.deleteManualActivity(versionId, activityId);
  }

  // ---------------------------------------------------------
  // REVISION IMPORT / EXPORT
  // ---------------------------------------------------------

  @Get('versions/compare')
  @Permissions('SCHEDULE.VERSION.READ')
  async compareVersions(@Query('v1') v1: string, @Query('v2') v2: string) {
    return this.versionService.compareVersions(+v1, +v2);
  }

  @Post('versions/:versionId/recalculate')
  @Permissions('SCHEDULE.VERSION.UPDATE')
  async recalculateSchedule(@Param('versionId') versionId: string) {
    return this.versionService.recalculateSchedule(+versionId);
  }

  @Get('versions/:versionId/export')
  @Permissions('SCHEDULE.VERSION.READ')
  async exportVersion(
    @Param('versionId') versionId: string,
    @Res() res: Response,
  ) {
    const activities =
      await this.versionService.getVersionActivities(+versionId);

    // Fetch Relationships for this project
    // Assuming all activities belong to the same project (which they should)
    let relationships: any[] = [];
    const projectId = activities[0]?.activity?.projectId; // Get from first av

    if (projectId) {
      relationships = await this.versionService.getVersionRelationships(+versionId);
    }

    const buffer = this.importService.generateRevisionTemplate(
      activities,
      relationships,
    );

    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="Schedule_R${versionId}.xlsx"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }

  @Get('versions/:versionId/export-msp')
  @Permissions('SCHEDULE.VERSION.READ')
  async exportVersionMsp(
    @Param('versionId', ParseIntPipe) versionId: number,
    @Res({ passthrough: true }) res: Response,
  ) {
    const xml = await this.versionService.exportVersionAsMsProjectXml(versionId);
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="WorkingSchedule_${versionId}.xml"`,
    );
    return xml;
  }

  @Post(':projectId/versions/import-revision')
  @Permissions('SCHEDULE.VERSION.CREATE')
  @UseInterceptors(FileInterceptor('file'))
  async importRevision(
    @Param('projectId') projectId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() body: { sourceVersionId: string; code: string },
  ) {
    const updates = this.importService.parseRevisionFile(file.buffer);
    return this.versionService.createRevisionWithUpdates(
      +projectId,
      +body.sourceVersionId,
      updates,
      body.code || 'Rev',
    );
  }

  @Post('look-ahead')
  @Permissions('PLANNING.LOOKAHEAD.CREATE')
  async getLookAhead(@Body() body: LookAheadDto) {
    return this.planningService.getLookAheadResources(
      body.projectId,
      body.startDate,
      body.endDate,
    );
  }

  // ── Smart Distribution ────────────────────────────────────────────────────

  // Auto-detects the project's EPS floor tree and returns activities matched
  // to each floor — no manual target selection needed.
  @Get(':projectId/smart-distribute/preview')
  @Permissions('PLANNING.MATRIX.READ')
  async smartDistributePreview(
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.smartDistributeService.preview(projectId);
  }

  @Post(':projectId/smart-distribute/suggest')
  @Permissions('PLANNING.MATRIX.READ')
  async smartDistributeSuggest(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: { targetEpsIds: number[] },
  ) {
    return this.smartDistributeService.suggest(projectId, body.targetEpsIds);
  }

  @Post(':projectId/smart-distribute/commit')
  @Permissions('PLANNING.MATRIX.UPDATE')
  @Auditable('SCHEDULE', 'SMART_DISTRIBUTE')
  async smartDistributeCommit(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() body: { mappings: { activityId: number; epsNodeIds: number[] }[] },
    @Request() req,
  ) {
    return this.smartDistributeService.commit(
      projectId,
      body.mappings,
      req.user,
    );
  }
}
