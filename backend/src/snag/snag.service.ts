import { createHash, randomUUID } from 'crypto';
import { readFileSync, realpathSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';
import { PassThrough } from 'stream';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, MoreThanOrEqual, Repository } from 'typeorm';
import PDFDocument from 'pdfkit';
import { EpsNodeType } from '../eps/eps.entity';
import { ProjectProfile } from '../eps/project-profile.entity';
import { QualityFloorStructure } from '../quality/entities/quality-floor-structure.entity';
import { QualityRoom } from '../quality/entities/quality-room.entity';
import { QualityUnit } from '../quality/entities/quality-unit.entity';
import { ReleaseStrategyApproverMode } from '../planning/entities/release-strategy-step.entity';
import { ReleaseStrategyService } from '../planning/release-strategy.service';
import { CustomerMilestoneService } from '../milestone/customer-milestone.service';
import { AuditService } from '../audit/audit.service';
import {
  SnagCommonChecklistItem,
  SnagCommonChecklistStatus,
  SnagList,
  SnagListStatus,
} from './entities/snag-list.entity';
import {
  SnagRound,
  SnagRoundDesnagPhaseStatus,
  SnagRoundLevelStatus,
  SnagRoundSnagPhaseStatus,
} from './entities/snag-round.entity';
import { SnagItem, SnagItemStatus } from './entities/snag-item.entity';
import { SnagCreateOperation } from './entities/snag-create-operation.entity';
import { SnagPhoto, SnagPhotoType } from './entities/snag-photo.entity';
import {
  SnagReleaseApproval,
  SnagReleaseApprovalStatus,
} from './entities/snag-release-approval.entity';
import {
  SnagReleaseApprovalStep,
  SnagReleaseApprovalStepStatus,
} from './entities/snag-release-approval-step.entity';
import {
  AdvanceApprovalDto,
  BulkCloseSnagItemsDto,
  BulkRectifySnagItemsDto,
  CloseSnagItemDto,
  CreateSnagItemDto,
  CreateSnagListDto,
  FinalClosureSnagRoundDto,
  HoldSnagItemDto,
  RectifySnagItemDto,
  ResetSnagRoundDto,
  RejectSnagRectificationDto,
  SkipSnagRoundDto,
  SubmitDesnagApprovalDto,
  SubmitSnagPhaseDto,
  CreateSnagProcessActivityDto,
  MoveSnagProcessActivityDto,
  ReorderSnagProcessActivitiesDto,
  ReorderSnagProcessStepsDto,
  UpsertSnagCommonPointDto,
  UpsertSnagProcessStepDto,
  UpdateSnagCommonChecklistDto,
} from './dto/snag.dto';
import { SnagProcessStep } from './entities/snag-process-step.entity';
import { SnagProcessActivity } from './entities/snag-process-activity.entity';
import { SnagCommonPoint } from './entities/snag-common-point.entity';
import { SnagRoundLevelClosure } from './entities/snag-round-level-closure.entity';
import { User } from '../users/user.entity';
import { Vendor } from '../workdoc/entities/vendor.entity';
import { WorkOrder } from '../workdoc/entities/work-order.entity';
import { parseSnagActionTime, snagActionTimes } from './snag-action-time';

type SnagCarryForwardRepos = {
  snagRoundRepo: Repository<SnagRound>;
  snagItemRepo: Repository<SnagItem>;
  snagPhotoRepo: Repository<SnagPhoto>;
};

type SnagVerifierStep = {
  stepOrder: number;
  stepName: string;
  assignedRoleId: number | null;
  assignedUserId: number | null;
  assignedUserIds: number[] | null;
  status: SnagReleaseApprovalStepStatus;
};

const DEFAULT_SNAG_PROCESS_STEPS = [
  { name: 'Snag 1 / De-snag 1', workflowSerialNo: 1 },
  { name: 'Snag 2 / De-snag 2', workflowSerialNo: 2 },
  { name: 'Snag 3 / De-snag 3', workflowSerialNo: 3 },
];

@Injectable()
export class SnagService {
  constructor(
    @InjectRepository(SnagList)
    private readonly snagListRepo: Repository<SnagList>,
    @InjectRepository(SnagRound)
    private readonly snagRoundRepo: Repository<SnagRound>,
    @InjectRepository(SnagItem)
    private readonly snagItemRepo: Repository<SnagItem>,
    @InjectRepository(SnagPhoto)
    private readonly snagPhotoRepo: Repository<SnagPhoto>,
    @InjectRepository(SnagReleaseApproval)
    private readonly approvalRepo: Repository<SnagReleaseApproval>,
    @InjectRepository(SnagReleaseApprovalStep)
    private readonly approvalStepRepo: Repository<SnagReleaseApprovalStep>,
    @InjectRepository(SnagProcessStep)
    private readonly processStepRepo: Repository<SnagProcessStep>,
    @InjectRepository(SnagProcessActivity)
    private readonly processActivityRepo: Repository<SnagProcessActivity>,
    @InjectRepository(SnagCommonPoint)
    private readonly commonPointRepo: Repository<SnagCommonPoint>,
    @InjectRepository(SnagRoundLevelClosure)
    private readonly levelClosureRepo: Repository<SnagRoundLevelClosure>,
    @InjectRepository(QualityFloorStructure)
    private readonly floorStructureRepo: Repository<QualityFloorStructure>,
    @InjectRepository(QualityUnit)
    private readonly qualityUnitRepo: Repository<QualityUnit>,
    @InjectRepository(QualityRoom)
    private readonly qualityRoomRepo: Repository<QualityRoom>,
    @InjectRepository(ProjectProfile)
    private readonly projectProfileRepo: Repository<ProjectProfile>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Vendor)
    private readonly vendorRepo: Repository<Vendor>,
    @InjectRepository(WorkOrder)
    private readonly workOrderRepo: Repository<WorkOrder>,
    private readonly releaseStrategyService: ReleaseStrategyService,
    private readonly milestoneService: CustomerMilestoneService,
    private readonly auditService: AuditService,
  ) {}

  async listProcessSteps(projectId: number) {
    const steps = await this.processStepRepo.find({
      where: { projectId },
      relations: ['activities', 'activities.activity', 'activities.commonPoints'],
      order: {
        workflowSerialNo: 'ASC',
        activities: { sortOrder: 'ASC', commonPoints: { sortOrder: 'ASC' } },
      } as any,
    });
    if (steps.length > 0) return steps;

    const defaults = await this.processStepRepo.save(
      DEFAULT_SNAG_PROCESS_STEPS.map((step) =>
        this.processStepRepo.create({
          projectId,
          name: step.name,
          workflowSerialNo: step.workflowSerialNo,
          description: null,
          isActive: true,
        }),
      ),
    );

    return defaults.map((step) =>
      this.processStepRepo.create({
        ...step,
        activities: [],
      }),
    );
  }

  async saveProcessStep(
    projectId: number,
    dto: UpsertSnagProcessStepDto,
    stepId?: number,
  ) {
    const name = dto.name?.trim();
    if (!name) throw new BadRequestException('Process step name is required');
    if (!Number.isInteger(dto.workflowSerialNo) || dto.workflowSerialNo < 1) {
      throw new BadRequestException('Workflow serial number must be 1 or more');
    }

    const existing = stepId
      ? await this.processStepRepo.findOne({ where: { id: stepId, projectId } })
      : null;
    if (stepId && !existing) {
      throw new NotFoundException('Snag process step not found');
    }

    const duplicate = await this.processStepRepo.findOne({
      where: { projectId, workflowSerialNo: dto.workflowSerialNo },
    });
    if (duplicate && duplicate.id !== stepId) {
      throw new BadRequestException(
        'Workflow serial number is already used in this project',
      );
    }

    await this.processStepRepo.save(
      this.processStepRepo.create({
        ...(existing || {}),
        projectId,
        name,
        description: dto.description?.trim() || null,
        workflowSerialNo: dto.workflowSerialNo,
        isActive: dto.isActive ?? existing?.isActive ?? true,
        raisePhotoRequired:
          dto.raisePhotoRequired ?? existing?.raisePhotoRequired ?? false,
        rectificationPhotoRequired:
          dto.rectificationPhotoRequired ??
          existing?.rectificationPhotoRequired ??
          false,
        desnagCompletionPhotoRequired:
          dto.desnagCompletionPhotoRequired ??
          existing?.desnagCompletionPhotoRequired ??
          false,
      }),
    );
    return this.listProcessSteps(projectId);
  }

  async deleteProcessStep(projectId: number, stepId: number) {
    const step = await this.processStepRepo.findOne({
      where: { id: stepId, projectId },
    });
    if (!step) throw new NotFoundException('Snag process step not found');
    await this.processStepRepo.delete(step.id);
    return this.listProcessSteps(projectId);
  }

  async reorderProcessSteps(
    projectId: number,
    dto: ReorderSnagProcessStepsDto,
  ) {
    const rows = await this.processStepRepo.find({ where: { projectId } });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const changed = dto.steps.map((item) => {
      const row = byId.get(item.id);
      if (!row) throw new NotFoundException('Snag process step not found');
      row.workflowSerialNo = item.workflowSerialNo;
      return row;
    });
    await this.processStepRepo.save(changed);
    return this.listProcessSteps(projectId);
  }

  async listActivityMap(projectId: number) {
    return this.listProcessSteps(projectId);
  }

  async addProcessActivity(
    projectId: number,
    dto: CreateSnagProcessActivityDto,
  ) {
    const step = await this.processStepRepo.findOne({
      where: { id: dto.processStepId, projectId },
    });
    if (!step) throw new NotFoundException('Snag process step not found');

    const customActivityName = dto.customActivityName?.trim() || null;
    const activityId = dto.activityId ?? null;
    if (!activityId && !customActivityName) {
      throw new BadRequestException(
        'Select a quality activity or enter a custom activity name',
      );
    }

    if (activityId) {
      const existing = await this.processActivityRepo.findOne({
        where: { projectId, activityId },
      });
      if (existing) {
        throw new BadRequestException(
          'This activity is already mapped to a snag process step',
        );
      }
    } else if (customActivityName) {
      const existingCustom = await this.processActivityRepo
        .createQueryBuilder('mapping')
        .where('mapping.projectId = :projectId', { projectId })
        .andWhere('LOWER(mapping.customActivityName) = LOWER(:name)', {
          name: customActivityName,
        })
        .getOne();
      if (existingCustom) {
        throw new BadRequestException(
          'This custom activity is already mapped to a snag process step',
        );
      }
    }

    await this.processActivityRepo.save(
      this.processActivityRepo.create({
        projectId,
        processStepId: step.id,
        activityId,
        customActivityName,
        description: dto.description?.trim() || null,
        sortOrder: dto.sortOrder ?? 0,
        isActive: true,
      }),
    );
    return this.listProcessSteps(projectId);
  }

  async updateProcessActivityDescription(
    projectId: number,
    mappingId: number,
    description: string,
  ) {
    const result = await this.processActivityRepo.update(
      { id: mappingId, projectId },
      { description: description.trim() || null },
    );
    if (!result.affected) {
      throw new NotFoundException('Snag activity mapping not found');
    }
    return this.listProcessSteps(projectId);
  }

  async moveProcessActivity(
    projectId: number,
    mappingId: number,
    dto: MoveSnagProcessActivityDto,
  ) {
    const mapping = await this.processActivityRepo.findOne({
      where: { id: mappingId, projectId },
    });
    if (!mapping) throw new NotFoundException('Snag process activity not found');
    const step = await this.processStepRepo.findOne({
      where: { id: dto.processStepId, projectId },
    });
    if (!step) throw new NotFoundException('Snag process step not found');
    mapping.processStepId = step.id;
    mapping.sortOrder = dto.sortOrder ?? mapping.sortOrder;
    await this.processActivityRepo.save(mapping);
    return this.listProcessSteps(projectId);
  }

  async reorderProcessActivities(
    projectId: number,
    dto: ReorderSnagProcessActivitiesDto,
  ) {
    const rows = await this.processActivityRepo.find({ where: { projectId } });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const changed = dto.activities.map((item) => {
      const row = byId.get(item.id);
      if (!row) throw new NotFoundException('Snag process activity not found');
      row.sortOrder = item.sortOrder;
      return row;
    });
    await this.processActivityRepo.save(changed);
    return this.listProcessSteps(projectId);
  }

  async deleteProcessActivity(projectId: number, mappingId: number) {
    const mapping = await this.processActivityRepo.findOne({
      where: { id: mappingId, projectId },
    });
    if (!mapping) throw new NotFoundException('Snag process activity not found');
    await this.processActivityRepo.delete(mapping.id);
    return this.listProcessSteps(projectId);
  }

  async saveCommonPoint(
    projectId: number,
    processActivityId: number,
    dto: UpsertSnagCommonPointDto,
    pointId?: number,
  ) {
    const mapping = await this.processActivityRepo.findOne({
      where: { id: processActivityId, projectId },
    });
    if (!mapping) throw new NotFoundException('Snag process activity not found');
    const title = dto.title?.trim();
    if (!title) throw new BadRequestException('Common snag point is required');
    const existing = pointId
      ? await this.commonPointRepo.findOne({ where: { id: pointId, projectId } })
      : null;
    if (pointId && !existing) {
      throw new NotFoundException('Common snag point not found');
    }

    await this.commonPointRepo.save(
      this.commonPointRepo.create({
        ...(existing || {}),
        projectId,
        processActivityId: mapping.id,
        activityId: mapping.activityId,
        title,
        description: dto.description?.trim() || null,
        severity: dto.severity?.trim() || 'medium',
        requiresEvidence: dto.requiresEvidence ?? existing?.requiresEvidence ?? false,
        sortOrder: dto.sortOrder ?? existing?.sortOrder ?? 0,
        isActive: dto.isActive ?? existing?.isActive ?? true,
      }),
    );
    return this.listProcessSteps(projectId);
  }

  async deleteCommonPoint(projectId: number, pointId: number) {
    const point = await this.commonPointRepo.findOne({
      where: { id: pointId, projectId },
    });
    if (!point) throw new NotFoundException('Common snag point not found');
    await this.commonPointRepo.delete(point.id);
    return this.listProcessSteps(projectId);
  }

  private async getMaxRoundNumber(projectId: number) {
    const configured = await this.processStepRepo.count({
      where: { projectId, isActive: true },
    });
    return configured > 0 ? configured : DEFAULT_SNAG_PROCESS_STEPS.length;
  }

  private async ensureRoundVerifierWorkflow(
    projectId: number,
    round: SnagRound,
    fallbackUserId?: number | null,
    manager?: EntityManager,
  ) {
    const approvals = manager?.getRepository(SnagReleaseApproval) ?? this.approvalRepo;
    const stepsRepo = manager?.getRepository(SnagReleaseApprovalStep) ?? this.approvalStepRepo;
    const rounds = manager?.getRepository(SnagRound) ?? this.snagRoundRepo;
    let approval = await approvals.findOne({
      where: { snagRoundId: round.id },
      relations: ['steps'],
    });

    if (!approval) {
      const resolution = await this.releaseStrategyService.resolveStrategy(
        projectId,
        {
          projectId,
          moduleCode: 'QUALITY',
          processCode: 'SNAG_RELEASE_APPROVAL',
          documentType: 'SNAG_ROUND_RELEASE',
          amount: 0,
        } as any,
      );

      const resolvedSteps = (
        resolution.matchedStrategy?.resolvedSteps?.length
          ? resolution.matchedStrategy.resolvedSteps
          : [
              {
                levelNo: 1,
                stepName: 'Checker',
                approverMode: ReleaseStrategyApproverMode.USER,
                userId: fallbackUserId ?? null,
                userIds: fallbackUserId ? [fallbackUserId] : [],
                roleId: null,
              },
            ]
      ).map((step: any, index: number): SnagVerifierStep => ({
        stepOrder: step.levelNo ?? index + 1,
        stepName: step.stepName || `Level ${step.levelNo ?? index + 1}`,
        assignedRoleId: step.roleId ?? null,
        assignedUserId: step.userId ?? null,
        assignedUserIds: step.userIds || (step.userId ? [step.userId] : null),
        status:
          (step.levelNo ?? index + 1) === 1
            ? SnagReleaseApprovalStepStatus.PENDING
            : SnagReleaseApprovalStepStatus.WAITING,
      }));

      approval = await approvals.save(
        approvals.create({
          snagRoundId: round.id,
          projectId,
          currentStepOrder: resolvedSteps[0]?.stepOrder ?? 1,
          status: SnagReleaseApprovalStatus.PENDING,
          releaseStrategyId: resolution.matchedStrategy?.id ?? null,
          processCode:
            resolution.matchedStrategy?.processCode ??
            'SNAG_RELEASE_APPROVAL',
        }),
      );

      await stepsRepo.save(
        resolvedSteps.map((step) =>
          stepsRepo.create({
            approvalId: approval!.id,
            stepOrder: step.stepOrder,
            stepName: step.stepName,
            assignedRoleId: step.assignedRoleId,
            assignedUserId: step.assignedUserId,
            assignedUserIds: step.assignedUserIds,
            status: step.status,
          }),
        ),
      );

      approval = await approvals.findOne({
        where: { id: approval.id },
        relations: ['steps'],
      });
    }

    const steps = [...(approval?.steps || [])].sort(
      (a, b) => a.stepOrder - b.stepOrder,
    );
    const activeStep =
      steps.find((step) => step.status === SnagReleaseApprovalStepStatus.PENDING) ||
      steps.find((step) => step.stepOrder === approval?.currentStepOrder) ||
      steps[0] ||
      null;

    if (activeStep) {
      let changed = false;
      if (round.currentVerifierLevel !== activeStep.stepOrder) {
        round.currentVerifierLevel = activeStep.stepOrder;
        changed = true;
      }
      if (round.currentVerifierLevelName !== activeStep.stepName) {
        round.currentVerifierLevelName = activeStep.stepName;
        changed = true;
      }
      if (!round.levelStatus) {
        round.levelStatus = SnagRoundLevelStatus.READY_PENDING;
        changed = true;
      }
      if (changed) {
        await rounds.save(round);
      }
    }

    return { approval, steps, activeStep };
  }

  private async requireActiveVerifierStep(
    projectId: number,
    round: SnagRound,
    userId: number,
    manager?: EntityManager,
  ) {
    const workflow = await this.ensureRoundVerifierWorkflow(
      projectId,
      round,
      userId,
      manager,
    );
    if (!workflow.activeStep) {
      throw new BadRequestException('No active snag checker level is configured');
    }
    if (await this.isAdminUser(userId)) {
      return workflow.activeStep;
    }
    const canAct = await this.canUserActOnStep(
      projectId,
      userId,
      workflow.activeStep,
    );
    if (!canAct) {
      throw new BadRequestException(
        `Only the active checker for ${workflow.activeStep.stepName} can perform this action`,
      );
    }
    return workflow.activeStep;
  }

  private async isAdminUser(userId?: number | null) {
    if (!userId) return false;
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: ['roles'],
    });
    return (
      user?.username?.toLowerCase() === 'admin' ||
      (user?.roles || []).some((role) => role.name === 'Admin')
    );
  }

  private async logAdminSnagOverride(
    userId: number | null | undefined,
    projectId: number,
    action: string,
    recordId?: string | number,
    details?: Record<string, any>,
  ) {
    if (!(await this.isAdminUser(userId))) return;
    await this.auditService.log(
      userId!,
      'QUALITY',
      `SNAG_ADMIN_${action}`,
      recordId,
      projectId,
      {
        adminOverride: true,
        ...details,
      },
    );
  }

  private async getRoundLevelClosures(roundId: number) {
    return this.levelClosureRepo.find({
      where: { snagRoundId: roundId },
      relations: ['closedBy'],
      order: { levelOrder: 'ASC' },
    });
  }

  private buildVerifierLevels<T extends Pick<SnagRoundLevelClosure, 'levelOrder' | 'levelName'>>(
    round: SnagRound,
    closures: T[],
  ) {
    const approval = (round.approvals || []).find(
      (entry) => entry.status === SnagReleaseApprovalStatus.PENDING,
    ) || (round.approvals || [])[0];
    const steps = [...(approval?.steps || [])].sort(
      (a, b) => a.stepOrder - b.stepOrder,
    );
    const items = round.items || [];
    const closuresByLevel = new Map(
      closures.map((closure) => [closure.levelOrder, closure]),
    );
    const stepByLevel = new Map<number, SnagReleaseApprovalStep>();
    steps.forEach((step) => stepByLevel.set(step.stepOrder, step));
    items.forEach((item) => {
      const levelOrder = item.verifierLevelOrder || 1;
      if (!stepByLevel.has(levelOrder)) {
        stepByLevel.set(levelOrder, {
          stepOrder: levelOrder,
          stepName: item.verifierLevelName || `Level ${levelOrder}`,
          status:
            levelOrder === (round.currentVerifierLevel || 1)
              ? SnagReleaseApprovalStepStatus.PENDING
              : SnagReleaseApprovalStepStatus.APPROVED,
        } as SnagReleaseApprovalStep);
      }
    });
    closures.forEach((closure) => {
      if (!stepByLevel.has(closure.levelOrder)) {
        stepByLevel.set(closure.levelOrder, {
          stepOrder: closure.levelOrder,
          stepName: closure.levelName || `Level ${closure.levelOrder}`,
          status: SnagReleaseApprovalStepStatus.APPROVED,
        } as SnagReleaseApprovalStep);
      }
    });
    if (!stepByLevel.size) {
      const levelOrder = round.currentVerifierLevel || 1;
      stepByLevel.set(levelOrder, {
        stepOrder: levelOrder,
        stepName: round.currentVerifierLevelName || 'Checker',
        status: SnagReleaseApprovalStepStatus.PENDING,
      } as SnagReleaseApprovalStep);
    }
    const sourceSteps = [...stepByLevel.values()].sort(
      (a, b) => a.stepOrder - b.stepOrder,
    );

    return sourceSteps.map((step) => {
      const levelItems = items.filter(
        (item) => (item.verifierLevelOrder || 1) === step.stepOrder,
      );
      const closure = closuresByLevel.get(step.stepOrder) || null;
      return {
        levelOrder: step.stepOrder,
        levelName: step.stepName,
        status: closure
          ? 'completed'
          : step.status === SnagReleaseApprovalStepStatus.PENDING
            ? round.levelStatus || 'snagging'
            : step.status,
        isActive:
          step.stepOrder === round.currentVerifierLevel &&
          step.status === SnagReleaseApprovalStepStatus.PENDING,
        raisedCount: levelItems.length,
        openCount: levelItems.filter((item) => item.status === SnagItemStatus.OPEN)
          .length,
        rectifiedPendingDesnagCount: levelItems.filter(
          (item) => item.status === SnagItemStatus.RECTIFIED,
        ).length,
        desnagConfirmedCount: levelItems.filter(
          (item) => item.status === SnagItemStatus.CLOSED,
        ).length,
        notSatisfactoryCount: levelItems.reduce(
          (sum, item) => sum + (item.notSatisfactoryCount || 0),
          0,
        ),
        closure,
      };
    });
  }

  private async buildConfiguredCommonChecklist(projectId: number) {
    const points = await this.commonPointRepo.find({
      where: { projectId, isActive: true },
      relations: ['processActivity', 'processActivity.activity'],
      order: {
        sortOrder: 'ASC',
      } as any,
    });

    return points.map((point, index): SnagCommonChecklistItem => ({
      id: randomUUID(),
      title: point.title,
      qualityRoomId: null,
      roomLabel: null,
      trade:
        point.processActivity?.activity?.activityName ||
        point.processActivity?.customActivityName ||
        null,
      sequence: index,
      status: 'IDENTIFIED',
      remarks: point.description || null,
      linkedSnagItemId: null,
      updatedAt: null,
      updatedById: null,
    }));
  }

  async listUnits(projectId: number) {
    const floors = await this.floorStructureRepo.find({
      where: { projectId },
      relations: ['floor', 'tower', 'tower.parent', 'units', 'units.rooms'],
      order: {
        tower: { order: 'ASC' },
        floor: { order: 'ASC' },
        units: { sequence: 'ASC' },
      } as any,
    });

    const lists = await this.snagListRepo.find({
      where: { projectId },
    });
    const listByUnitId = new Map<number, SnagList>(
      lists.map((item) => [item.qualityUnitId, item]),
    );

    return floors.flatMap((floor) => {
      const tower = floor.tower;
      const block =
        tower?.parent && tower.parent.type === EpsNodeType.BLOCK
          ? tower.parent
          : null;

      return (floor.units || []).map((unit) => {
        const snagList = listByUnitId.get(unit.id);
        return {
          qualityUnitId: unit.id,
          unitLabel: unit.name,
          floorId: floor.floorId,
          floorLabel: floor.floor?.name || `Floor ${floor.floorId}`,
          towerId: floor.towerId,
          towerLabel: tower?.name || `Tower ${floor.towerId}`,
          blockId: block?.id ?? null,
          blockLabel: block?.name ?? null,
          roomCount: (unit.rooms || []).length,
          snagListId: snagList?.id ?? null,
          currentRound: snagList?.currentRound ?? 1,
          overallStatus: snagList?.overallStatus ?? 'unready',
          commonChecklistCount: snagList?.commonChecklist?.length ?? 0,
        };
      });
    });
  }

  async listProjectVendors(projectId: number) {
    const toVendorOption = (vendor: Vendor) => ({
      id: vendor.id,
      name: vendor.name,
      vendorCode: vendor.vendorCode,
      contactPerson: vendor.contactPerson,
      phone: vendor.mobileNumber || vendor.contactPhone || vendor.telNo,
      email: vendor.contactEmail,
    });
    const workOrders = await this.workOrderRepo.find({
      where: { projectId },
      relations: ['vendor'],
    });
    const vendorMap = new Map<number, Vendor>();
    for (const workOrder of workOrders) {
      if (workOrder.vendor && !vendorMap.has(workOrder.vendor.id)) {
        vendorMap.set(workOrder.vendor.id, workOrder.vendor);
      }
    }
    if (!vendorMap.size) {
      const vendors = await this.vendorRepo.find({ order: { name: 'ASC' } });
      return vendors.map(toVendorOption);
    }
    return [...vendorMap.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    ).map(toVendorOption);
  }

  async createOrGetList(
    projectId: number,
    dto: CreateSnagListDto,
    userId: number,
  ) {
    const unit = await this.qualityUnitRepo.findOne({
      where: { id: dto.qualityUnitId },
      relations: ['rooms'],
    });
    if (!unit) throw new NotFoundException('Quality unit not found');

    let snagList = await this.snagListRepo.findOne({
      where: { projectId, qualityUnitId: dto.qualityUnitId },
      relations: ['rounds'],
    });

    if (!snagList) {
      const commonChecklist = await this.buildConfiguredCommonChecklist(projectId);
      snagList = await this.snagListRepo.save(
        this.snagListRepo.create({
          projectId,
          epsNodeId: dto.epsNodeId ?? null,
          qualityUnitId: dto.qualityUnitId,
          unitLabel: unit.name,
          currentRound: 1,
          overallStatus: SnagListStatus.READY_FOR_SNAG,
          commonChecklist,
          createdById: userId,
        }),
      );

      const round = await this.snagRoundRepo.save(
        this.snagRoundRepo.create({
          snagListId: snagList.id,
          roundNumber: 1,
          snagPhaseStatus: SnagRoundSnagPhaseStatus.OPEN,
          desnagPhaseStatus: SnagRoundDesnagPhaseStatus.LOCKED,
          currentVerifierLevel: 1,
          levelStatus: SnagRoundLevelStatus.READY_PENDING,
          initiatedById: userId,
        }),
      );
      await this.ensureRoundVerifierWorkflow(projectId, round, userId);
    }

    return this.getListDetail(projectId, snagList.id);
  }

  async markCurrentRoundReady(projectId: number, listId: number, userId: number) {
    const snagList = await this.requireList(projectId, listId);
    if (snagList.overallStatus !== SnagListStatus.RELEASED) {
      throw new BadRequestException(
        'Only released units waiting for the next snag cycle can be marked ready',
      );
    }

    const maxRoundNumber = await this.getMaxRoundNumber(projectId);
    if (snagList.currentRound >= maxRoundNumber) {
      throw new BadRequestException(
        'All configured snag cycles are already complete',
      );
    }

    const nextRoundNumber = snagList.currentRound + 1;
    snagList.currentRound = nextRoundNumber;
    snagList.overallStatus = SnagListStatus.READY_FOR_SNAG;
    await this.openNextRoundWithCarryForward(snagList, nextRoundNumber);

    const nextRound = await this.requireRound(snagList.id, nextRoundNumber);
    if (!nextRound.initiatedById) {
      nextRound.initiatedById = userId || null;
      await this.snagRoundRepo.save(nextRound);
    }
    await this.ensureRoundVerifierWorkflow(projectId, nextRound, userId);

    await this.snagListRepo.save(snagList);
    return this.getListDetail(projectId, snagList.id);
  }

  async resetReadyForSnag(
    projectId: number,
    listId: number,
    userId?: number | null,
  ) {
    const snagList = await this.requireList(projectId, listId);
    const isAdmin = await this.isAdminUser(userId);
    if (snagList.overallStatus !== SnagListStatus.READY_FOR_SNAG) {
      throw new BadRequestException(
        'Only ready-for-snag units can be reset to unready',
      );
    }

    const itemCount = await this.snagItemRepo.count({
      where: { snagListId: snagList.id },
    });
    if (itemCount > 0 && !isAdmin) {
      throw new BadRequestException(
        'Unit cannot be reset to unready after snag points are raised',
      );
    }

    await this.snagListRepo.delete(snagList.id);
    await this.logAdminSnagOverride(userId, projectId, 'RESET_READY', listId, {
      qualityUnitId: snagList.qualityUnitId,
      itemCount,
      previousStatus: snagList.overallStatus,
    });
    return { reset: true };
  }

  async getProjectAnalytics(projectId: number) {
    const [units, lists] = await Promise.all([
      this.listUnits(projectId),
      this.snagListRepo.find({
        where: { projectId },
        relations: [
          'qualityUnit',
          'qualityUnit.floorStructure',
          'qualityUnit.floorStructure.tower',
          'qualityUnit.floorStructure.floor',
          'rounds',
          'rounds.items',
        ],
      }),
    ]);

    const statusCounts = this.countBy(units, (unit) => unit.overallStatus);
    const processCounts = this.countBy(
      units.filter((unit) => unit.snagListId),
      (unit) => `Snag ${unit.currentRound}`,
    );
    const towerCounts = this.countBy(
      units.filter((unit) => unit.snagListId),
      (unit) => unit.towerLabel || 'Unassigned Tower',
    );
    const floorCounts = this.countBy(
      units.filter((unit) => unit.snagListId),
      (unit) => unit.floorLabel || 'Unassigned Floor',
    );

    const allItems = lists.flatMap((list) =>
      (list.rounds || []).flatMap((round) =>
        (round.items || []).map((item) => ({
          item,
          list,
          round,
          tower:
            list.qualityUnit?.floorStructure?.tower?.name || 'Unassigned Tower',
          floor:
            list.qualityUnit?.floorStructure?.floor?.name || 'Unassigned Floor',
        })),
      ),
    );
    const openItems = allItems.filter(({ item }) => item.status === SnagItemStatus.OPEN);
    const rectifiedItems = allItems.filter(
      ({ item }) => item.status === SnagItemStatus.RECTIFIED,
    );
    const closedItems = allItems.filter(({ item }) => item.status === SnagItemStatus.CLOSED);
    const rejectedItems = allItems.filter(
      ({ item }) => (item.notSatisfactoryCount || 0) > 0,
    );
    const now = Date.now();
    const ageInDays = (date?: Date | null) => {
      if (!date) return 0;
      const time = new Date(date).getTime();
      if (Number.isNaN(time)) return 0;
      return Math.max(0, Math.floor((now - time) / 86400000));
    };

    return {
      summary: {
        totalUnits: units.length,
        notReadyUnits: units.filter((unit) => unit.overallStatus === 'unready').length,
        readyUnits: units.filter((unit) => unit.overallStatus === 'ready_for_snag').length,
        snaggingUnits: units.filter((unit) => unit.overallStatus === 'snagging').length,
        desnaggingUnits: units.filter((unit) => unit.overallStatus === 'desnagging').length,
        customerInspectionReadyUnits: units.filter(
          (unit) => unit.overallStatus === 'handover_ready',
        ).length,
        totalSnagPoints: allItems.length,
        openSnagPoints: openItems.length,
        rectifiedPendingDesnag: rectifiedItems.length,
        closedSnagPoints: closedItems.length,
        notSatisfactoryPoints: rejectedItems.length,
        averageOpenAgeDays: openItems.length
          ? Number(
              (
                openItems.reduce(
                  (sum, entry) => sum + ageInDays(entry.item.raisedAt),
                  0,
                ) / openItems.length
              ).toFixed(1),
            )
          : 0,
      },
      byStatus: this.mapToRows(statusCounts),
      byProcessStep: this.mapToRows(processCounts),
      byTower: this.mapToRows(towerCounts),
      byFloor: this.mapToRows(floorCounts).slice(0, 12),
      byRoom: this.mapToRows(
        this.countBy(allItems, ({ item }) => item.roomLabel || 'Common Area'),
      ).slice(0, 12),
      byActivity: this.mapToRows(
        this.countBy(allItems, ({ item }) => item.trade || 'Others'),
      ).slice(0, 12),
      byPriority: this.mapToRows(
        this.countBy(allItems, ({ item }) => item.priority || 'medium'),
      ),
      agingBuckets: [
        { label: '0-3 days', count: openItems.filter(({ item }) => ageInDays(item.raisedAt) <= 3).length },
        { label: '4-7 days', count: openItems.filter(({ item }) => ageInDays(item.raisedAt) >= 4 && ageInDays(item.raisedAt) <= 7).length },
        { label: '8-14 days', count: openItems.filter(({ item }) => ageInDays(item.raisedAt) >= 8 && ageInDays(item.raisedAt) <= 14).length },
        { label: '15+ days', count: openItems.filter(({ item }) => ageInDays(item.raisedAt) >= 15).length },
      ],
      recurringSnags: this.mapToRows(
        this.countBy(allItems, ({ item }) => item.defectTitle || 'Untitled snag'),
      ).slice(0, 10),
      blockedUnits: lists
        .filter((list) =>
          (list.rounds || []).some((round) =>
            (round.items || []).some((item) => (item.notSatisfactoryCount || 0) > 0),
          ),
        )
        .slice(0, 10)
        .map((list) => ({
          listId: list.id,
          unitLabel: list.unitLabel,
          currentRound: list.currentRound,
          status: list.overallStatus,
        })),
    };
  }

  async getListDetail(projectId: number, listId: number) {
    const snagList = await this.snagListRepo.findOne({
      where: { id: listId, projectId },
      relations: [
        'rounds',
        'rounds.finalClosureSignedBy',
        'rounds.items',
        'rounds.items.vendor',
        'rounds.items.photos',
        'rounds.items.raisedBy',
        'rounds.items.rectifiedBy',
        'rounds.items.closedBy',
        'rounds.levelClosures',
        'rounds.levelClosures.closedBy',
        'rounds.approvals',
        'rounds.approvals.steps',
      ],
    });
    if (!snagList) throw new NotFoundException('Snag list not found');

    const unit = await this.qualityUnitRepo.findOne({
      where: { id: snagList.qualityUnitId },
      relations: ['rooms'],
      order: { rooms: { sequence: 'ASC' } } as any,
    });

    return {
      ...snagList,
      commonChecklist: this.normalizeChecklistItems(snagList.commonChecklist),
      unit,
      processSteps: await this.listProcessSteps(projectId),
      rounds: [...(snagList.rounds || [])]
        .sort((a, b) => a.roundNumber - b.roundNumber)
        .map((round) => this.serializeRound(round)),
    };
  }

  async updateCommonChecklist(
    projectId: number,
    listId: number,
    dto: UpdateSnagCommonChecklistDto,
    userId: number,
  ) {
    const snagList = await this.requireList(projectId, listId);
    snagList.commonChecklist = await this.sanitizeChecklistItems(
      snagList,
      dto.items || [],
      userId,
    );
    await this.snagListRepo.save(snagList);

    return {
      commonChecklist: snagList.commonChecklist,
    };
  }

  async addSnagItem(
    projectId: number,
    listId: number,
    roundNumber: number,
    dto: CreateSnagItemDto,
    userId: number,
  ) {
    const receivedAt = new Date();
    if (dto.operationId != null &&
        (typeof dto.operationId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(dto.operationId))) {
      throw new BadRequestException('operationId must be a UUID v4');
    }
    if (dto.expectedVerifierLevel != null &&
        (!Number.isInteger(dto.expectedVerifierLevel) || dto.expectedVerifierLevel < 1)) {
      throw new BadRequestException('expectedVerifierLevel must be a positive integer');
    }
    const { itemId, replayed } = await this.snagItemRepo.manager.transaction(async (manager) => {
      const lists = manager.getRepository(SnagList);
      const snagList = await lists.findOne({
        where: { id: listId, projectId },
        lock: { mode: 'for_no_key_update' },
      });
      if (!snagList) throw new NotFoundException('Snag list not found');
      const round = await manager.getRepository(SnagRound).findOne({
        where: { snagListId: listId, roundNumber },
        lock: { mode: 'for_no_key_update' },
      });
      if (!round) throw new NotFoundException('Snag round not found');
      return this.persistSnagItem(manager, projectId, snagList, round, dto, userId, receivedAt);
    });
    return {
      ...(await this.getListDetail(projectId, listId)),
      createdSnagItemId: itemId,
      replayed,
    };
  }

  private async persistSnagItem(
    manager: EntityManager,
    projectId: number,
    snagList: SnagList,
    round: SnagRound,
    dto: CreateSnagItemDto,
    userId: number,
    receivedAt = new Date(),
  ) {
    const operationId = dto.operationId?.toLowerCase();
    const operations = manager.getRepository(SnagCreateOperation);
    const operationKey = operationId
      ? { roundId: round.id, actorId: userId, operationId }
      : null;
    const clientAt = parseSnagActionTime(dto.clientActionAt);
    const fingerprint = createHash('sha256').update(JSON.stringify([
      dto.qualityRoomId ?? null, dto.roomLabel ?? null, dto.defectTitle,
      dto.defectDescription ?? null, dto.trade ?? null, dto.vendorId ?? null,
      dto.vendorName ?? null, dto.priority ?? 'medium', dto.linkedChecklistItemId ?? null,
      dto.beforePhotoUrls ?? [],
      dto.expectedVerifierLevel ?? null,
      // Keep the legacy fingerprint for clients that do not send a timestamp.
      ...(clientAt ? [clientAt.toISOString()] : []),
    ])).digest('hex');
    if (operationKey) {
      const previous = await operations.findOneBy(operationKey);
      if (previous) {
        if (previous.fingerprint !== fingerprint) {
          throw new ConflictException('Snag operation ID was already used with different data');
        }
        if (previous.itemId === null) {
          throw new ConflictException('The snag point for this operation was deleted or reset');
        }
        return { itemId: previous.itemId, replayed: true };
      }
    }
    const photoConfig = await this.getPhotoRequirementConfig(
      projectId,
      round.roundNumber,
    );
    if (photoConfig.raisePhotoRequired && !dto.beforePhotoUrls?.length) {
      throw new BadRequestException(
        'Before photos are required while raising a snag',
      );
    }
    if (round.isSkipped) {
      throw new BadRequestException(
        'Skipped snag cycles cannot accept new snag items',
      );
    }
    if (round.finalClosureSignedAt) {
      throw new BadRequestException(
        'This snag cycle is finally closed. Mark the next cycle ready before raising new snag points',
      );
    }
    if (snagList.currentRound !== round.roundNumber) {
      throw new BadRequestException(
        'Snag points can be raised only in the current snag cycle',
      );
    }
    if (snagList.overallStatus === SnagListStatus.RELEASED) {
      throw new BadRequestException(
        'Maker must mark this unit ready for the next snag cycle before snag points can be raised',
      );
    }
    if (!this.canRaiseInRound(round)) {
      throw new BadRequestException(
        'Snag phase is already submitted for this round',
      );
    }

    const activeStep = await this.requireActiveVerifierStep(projectId, round, userId, manager);
    if (dto.expectedVerifierLevel != null && dto.expectedVerifierLevel !== activeStep.stepOrder) {
      throw new ConflictException('The active checker level changed. Refresh and review the queued snag point.');
    }
    const lists = manager.getRepository(SnagList);
    const rounds = manager.getRepository(SnagRound);
    const items = manager.getRepository(SnagItem);
    if (
      snagList.overallStatus === SnagListStatus.READY_FOR_SNAG ||
      snagList.overallStatus === SnagListStatus.DESNAGGING
    ) {
      snagList.overallStatus = SnagListStatus.SNAGGING;
      await lists.save(snagList);
    }

    if (round.snagPhaseStatus !== SnagRoundSnagPhaseStatus.OPEN) {
      await this.reopenRoundForAdditionalSnags(round, rounds);
    }

    const room = await this.resolveRoomForList(snagList, dto.qualityRoomId);
    const vendor = dto.vendorId
      ? await this.vendorRepo.findOne({ where: { id: dto.vendorId } })
      : null;
    if (dto.vendorId && !vendor) {
      throw new BadRequestException('Selected vendor was not found');
    }
    const vendorName = vendor?.name || dto.vendorName?.trim() || null;
    const { actionAt, syncedAt } = snagActionTimes(dto.clientActionAt, receivedAt);
    const item = await items.save(
      items.create({
        snagListId: snagList.id,
        snagRoundId: round.id,
        qualityRoomId: room?.id ?? null,
        roomLabel: room?.name ?? dto.roomLabel?.trim() ?? null,
        defectTitle: dto.defectTitle,
        defectDescription: dto.defectDescription ?? null,
        trade: dto.trade ?? null,
        vendorId: vendor?.id ?? null,
        vendorName,
        priority: dto.priority ?? 'medium',
        verifierLevelOrder: activeStep.stepOrder,
        verifierLevelName: activeStep.stepName,
        raisedByVerifierUserId: userId,
        raisedById: userId,
        raisedAt: actionAt,
        raisedSyncedAt: syncedAt,
      }),
    );

    round.levelStatus = SnagRoundLevelStatus.SNAGGING;
    round.currentVerifierLevel = activeStep.stepOrder;
    round.currentVerifierLevelName = activeStep.stepName;
    await rounds.save(round);

    await this.savePhotos(item.id, dto.beforePhotoUrls || [], SnagPhotoType.BEFORE, manager.getRepository(SnagPhoto));

    if (dto.linkedChecklistItemId) {
      await this.attachChecklistItemToSnag(
        snagList.id,
        dto.linkedChecklistItemId,
        item.id,
        userId,
        lists,
      );
    }
    if (operationKey) await operations.insert({ ...operationKey, fingerprint, itemId: item.id });
    return { itemId: item.id, replayed: false };
  }

  async bulkRectifyItems(
    projectId: number,
    listId: number,
    roundNumber: number,
    dto: BulkRectifySnagItemsDto,
    userId: number,
  ) {
    const { actionAt, syncedAt } = snagActionTimes(dto.clientActionAt);
    const snagList = await this.requireList(projectId, listId);
    const round = await this.requireRound(snagList.id, roundNumber);
    const photoConfig = await this.getPhotoRequirementConfig(
      projectId,
      round.roundNumber,
    );
    if (photoConfig.rectificationPhotoRequired && !dto.afterPhotoUrls?.length) {
      throw new BadRequestException(
        'After photos are required while rectifying snag items',
      );
    }
    const items = await this.requireBulkItems(projectId, dto.itemIds);
    const activeStep = await this.requireActiveVerifierStep(
      projectId,
      round,
      userId,
    );

    for (const item of items) {
      if (item.snagListId !== snagList.id || item.snagRoundId !== round.id) {
        throw new BadRequestException(
          'Selected snag items must belong to the same unit round',
        );
      }
      if (item.status !== SnagItemStatus.OPEN) {
        throw new BadRequestException(
          'Only open snag items can be marked as rectified',
        );
      }
      item.status = SnagItemStatus.RECTIFIED;
      item.rectifiedById = userId;
      item.rectifiedAt = actionAt;
      item.rectifiedSyncedAt = syncedAt;
      item.rectificationNotes = dto.rectificationNotes?.trim() || null;
    }

    await this.snagItemRepo.save(items);
    round.levelStatus = SnagRoundLevelStatus.RECTIFICATION;
    await this.snagRoundRepo.save(round);
    for (const item of items) {
      await this.savePhotos(item.id, dto.afterPhotoUrls || [], SnagPhotoType.AFTER);
      await this.syncChecklistStatusForSnag(
        item.snagListId,
        item.id,
        'RECTIFIED',
        userId,
      );
    }

    await this.openDesnagWhenAllRectified(projectId, snagList, round, userId);

    return this.getListDetail(projectId, snagList.id);
  }

  async rectifyItem(
    projectId: number,
    itemId: number,
    dto: RectifySnagItemDto,
    userId: number,
  ) {
    const { actionAt, syncedAt } = snagActionTimes(dto.clientActionAt);
    const item = await this.requireItem(projectId, itemId);
    const round = await this.requireRoundById(projectId, item.snagRoundId);
    const photoConfig = await this.getPhotoRequirementConfig(
      projectId,
      round.roundNumber,
    );
    if (photoConfig.rectificationPhotoRequired && !dto.afterPhotoUrls?.length) {
      throw new BadRequestException(
        'After photos are required while rectifying a snag',
      );
    }
    if (item.status !== SnagItemStatus.OPEN) {
      throw new BadRequestException('Only open snag items can be rectified');
    }

    item.status = SnagItemStatus.RECTIFIED;
    item.rectifiedById = userId;
    item.rectifiedAt = actionAt;
    item.rectifiedSyncedAt = syncedAt;
    item.rectificationNotes = dto.rectificationNotes?.trim() || null;
    await this.snagItemRepo.save(item);
    round.levelStatus = SnagRoundLevelStatus.RECTIFICATION;
    await this.snagRoundRepo.save(round);
    await this.savePhotos(item.id, dto.afterPhotoUrls || [], SnagPhotoType.AFTER);
    await this.syncChecklistStatusForSnag(
      item.snagListId,
      item.id,
      'RECTIFIED',
      userId,
    );

    const snagList = await this.requireList(projectId, item.snagListId);
    await this.openDesnagWhenAllRectified(projectId, snagList, round, userId);

    return this.getListDetail(projectId, item.snagListId);
  }

  async bulkCloseItems(
    projectId: number,
    listId: number,
    roundNumber: number,
    dto: BulkCloseSnagItemsDto,
    userId: number,
  ) {
    const { actionAt, syncedAt } = snagActionTimes(dto.clientActionAt);
    const snagList = await this.requireList(projectId, listId);
    const round = await this.requireRound(snagList.id, roundNumber);
    const photoConfig = await this.getPhotoRequirementConfig(
      projectId,
      round.roundNumber,
    );
    if (
      photoConfig.desnagCompletionPhotoRequired &&
      !dto.closurePhotoUrls?.length
    ) {
      throw new BadRequestException(
        'Closure photos are required while marking de-snag completed',
      );
    }
    const activeStep = await this.requireActiveVerifierStep(
      projectId,
      round,
      userId,
    );
    const isAdmin = await this.isAdminUser(userId);
    const items = await this.requireBulkItems(projectId, dto.itemIds);

    for (const item of items) {
      if (item.snagListId !== snagList.id || item.snagRoundId !== round.id) {
        throw new BadRequestException(
          'Selected snag items must belong to the same unit round',
        );
      }
      if (item.status !== SnagItemStatus.RECTIFIED) {
        throw new BadRequestException(
          'Only rectified snag items can be closed',
        );
      }
      if ((item.verifierLevelOrder || 1) !== activeStep.stepOrder && !isAdmin) {
        throw new BadRequestException(
          'Only snag points raised at the active checker level can be de-snag confirmed',
        );
      }
      item.status = SnagItemStatus.CLOSED;
      item.closedById = userId;
      item.closedAt = actionAt;
      item.closedSyncedAt = syncedAt;
      item.closureRemarks = dto.remarks?.trim() || null;
    }

    await this.snagItemRepo.save(items);
    for (const item of items) {
      await this.savePhotos(
        item.id,
        dto.closurePhotoUrls || [],
        SnagPhotoType.CLOSURE,
      );
      await this.syncChecklistStatusForSnag(
        item.snagListId,
        item.id,
        'RECTIFIED',
        userId,
      );
    }

    await this.advanceRoundIfAllDesnagCompleted(projectId, snagList, round);
    await this.logAdminSnagOverride(userId, projectId, 'BULK_CLOSE_ITEMS', round.id, {
      snagListId: snagList.id,
      roundNumber,
      activeVerifierLevel: activeStep.stepOrder,
      itemIds: dto.itemIds,
    });

    return this.getListDetail(projectId, snagList.id);
  }

  async closeItem(
    projectId: number,
    itemId: number,
    dto: CloseSnagItemDto,
    userId: number,
  ) {
    const { actionAt, syncedAt } = snagActionTimes(dto.clientActionAt);
    const item = await this.requireItem(projectId, itemId);
    const round = await this.requireRoundById(projectId, item.snagRoundId);
    const activeStep = await this.requireActiveVerifierStep(
      projectId,
      round,
      userId,
    );
    const isAdmin = await this.isAdminUser(userId);
    const photoConfig = await this.getPhotoRequirementConfig(
      projectId,
      round.roundNumber,
    );
    if (
      photoConfig.desnagCompletionPhotoRequired &&
      !dto.closurePhotoUrls?.length
    ) {
      throw new BadRequestException(
        'Closure photos are required while marking de-snag completed',
      );
    }
    if (item.status !== SnagItemStatus.RECTIFIED) {
      throw new BadRequestException('Only rectified snag items can be closed');
    }
    if ((item.verifierLevelOrder || 1) !== activeStep.stepOrder && !isAdmin) {
      throw new BadRequestException(
        'Only snag points raised at the active checker level can be de-snag confirmed',
      );
    }

    item.status = SnagItemStatus.CLOSED;
    item.closedById = userId;
    item.closedAt = actionAt;
    item.closedSyncedAt = syncedAt;
    item.closureRemarks = dto.remarks?.trim() || null;
    await this.snagItemRepo.save(item);
    await this.savePhotos(
      item.id,
      dto.closurePhotoUrls || [],
      SnagPhotoType.CLOSURE,
    );
    await this.syncChecklistStatusForSnag(
      item.snagListId,
      item.id,
      'RECTIFIED',
      userId,
    );

    const snagList = await this.requireList(projectId, item.snagListId);
    await this.advanceRoundIfAllDesnagCompleted(projectId, snagList, round);
    await this.logAdminSnagOverride(userId, projectId, 'CLOSE_ITEM', item.id, {
      snagListId: item.snagListId,
      snagRoundId: item.snagRoundId,
      itemVerifierLevel: item.verifierLevelOrder || 1,
      activeVerifierLevel: activeStep.stepOrder,
    });

    return this.getListDetail(projectId, item.snagListId);
  }

  async rejectRectification(
    projectId: number,
    itemId: number,
    dto: RejectSnagRectificationDto,
    userId: number,
  ) {
    const item = await this.requireItem(projectId, itemId);
    const round = await this.requireRoundById(projectId, item.snagRoundId);
    const activeStep = await this.requireActiveVerifierStep(
      projectId,
      round,
      userId,
    );
    const isAdmin = await this.isAdminUser(userId);
    if (item.status !== SnagItemStatus.RECTIFIED) {
      throw new BadRequestException(
        'Only rectified snag items can be marked not satisfactory',
      );
    }
    if ((item.verifierLevelOrder || 1) !== activeStep.stepOrder && !isAdmin) {
      throw new BadRequestException(
        'Only snag points raised at the active checker level can be marked not satisfactory',
      );
    }

    await this.snagItemRepo.manager.transaction(async (manager) => {
      const items = manager.getRepository(SnagItem);
      const current = await items.findOne({
        where: { id: item.id, snagRoundId: round.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current || current.status !== SnagItemStatus.RECTIFIED ||
          current.rectifiedById !== item.rectifiedById ||
          current.rectifiedAt?.getTime() !== item.rectifiedAt?.getTime() ||
          current.rectifiedSyncedAt?.getTime() !== item.rectifiedSyncedAt?.getTime()) {
        throw new ConflictException('Rectification changed. Refresh the snag point and try again.');
      }
      const actorIds = [...new Set([current.rectifiedById, userId].filter((id): id is number => id != null))];
      const actors = await manager.getRepository(User).find({
        where: { id: In(actorIds) },
        select: { id: true, displayName: true, username: true },
      });
      const names = new Map(actors.map((actor) => [actor.id, this.getSnagActorName(actor)]));
      const rejectedAt = new Date();
      const remarks = dto.remarks?.trim() || null;
      current.rectificationHistory = [...(current.rectificationHistory || []), {
        rectifiedById: current.rectifiedById,
        rectifiedByName: names.get(current.rectifiedById!) ?? null,
        rectifiedAt: current.rectifiedAt?.toISOString() ?? null,
        rectifiedSyncedAt: current.rectifiedSyncedAt?.toISOString() ?? null,
        rectificationNotes: current.rectificationNotes ?? null,
        rejectedById: userId,
        rejectedByName: names.get(userId) ?? null,
        rejectedAt: rejectedAt.toISOString(),
        remarks,
      }];
      current.status = SnagItemStatus.OPEN;
      current.notSatisfactoryCount = (current.notSatisfactoryCount || 0) + 1;
      current.lastNotSatisfactoryRemarks = remarks;
      current.lastNotSatisfactoryAt = rejectedAt;
      current.lastNotSatisfactoryById = userId;
      current.rectifiedAt = null;
      current.rectifiedSyncedAt = null;
      current.rectifiedById = null;
      current.rectificationNotes = null;
      await items.save(current);
    });
    await this.syncChecklistStatusForSnag(
      item.snagListId,
      item.id,
      'IDENTIFIED',
      userId,
    );
    await this.snagListRepo.update(item.snagListId, {
      overallStatus: SnagListStatus.SNAGGING,
    });
    round.levelStatus = SnagRoundLevelStatus.REJECTED;
    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.OPEN;
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.OPEN;
    await this.snagRoundRepo.save(round);
    await this.logAdminSnagOverride(userId, projectId, 'REVERSE_RECTIFICATION', item.id, {
      snagListId: item.snagListId,
      snagRoundId: item.snagRoundId,
      itemVerifierLevel: item.verifierLevelOrder || 1,
      activeVerifierLevel: activeStep.stepOrder,
      remarks: dto.remarks?.trim() || null,
    });

    return this.getListDetail(projectId, item.snagListId);
  }

  async holdItem(projectId: number, itemId: number, dto: HoldSnagItemDto) {
    const item = await this.requireItem(projectId, itemId);
    if (item.status === SnagItemStatus.CLOSED) {
      throw new BadRequestException('Closed snag items cannot be put on hold');
    }

    item.status = SnagItemStatus.ON_HOLD;
    item.holdReason = dto.holdReason;
    await this.snagItemRepo.save(item);
    await this.syncChecklistStatusForSnag(
      item.snagListId,
      item.id,
      'IDENTIFIED',
      null,
    );

    return this.getListDetail(projectId, item.snagListId);
  }

  async deleteItem(
    projectId: number,
    itemId: number,
    currentUser: {
      id?: number;
      roles?: string[];
      permissions?: string[];
    } | null,
  ) {
    const item = await this.snagItemRepo.findOne({
      where: { id: itemId },
      relations: ['snagList', 'snagRound'],
    });
    if (!item || item.snagList?.projectId !== projectId) {
      throw new NotFoundException('Snag item not found');
    }

    const isAdmin = await this.isAdminUser(currentUser?.id);
    const isDeleteAdmin = this.userHasExactPermission(
      currentUser,
      'QUALITY.SNAG.DELETE',
    ) || isAdmin;

    if (!isDeleteAdmin) {
      throw new ForbiddenException(
        'Only authorized admins can permanently delete snag items',
      );
    }

    await this.snagItemRepo.manager.transaction(async (manager) => {
      const txListRepo = manager.getRepository(SnagList);
      const txItemRepo = manager.getRepository(SnagItem);

      const snagList = await txListRepo.findOne({
        where: { id: item.snagListId, projectId },
      });
      if (!snagList) {
        throw new NotFoundException('Snag list not found');
      }

      this.clearChecklistLinksForDeletedItems(
        snagList,
        new Set([item.id]),
        currentUser?.id ?? null,
      );

      await txListRepo.save(snagList);
      await txItemRepo.delete(item.id);
    });

    await this.logAdminSnagOverride(currentUser?.id, projectId, 'DELETE_ITEM', item.id, {
      snagListId: item.snagListId,
      snagRoundId: item.snagRoundId,
      defectTitle: item.defectTitle,
      status: item.status,
    });
    return this.getListDetail(projectId, item.snagListId);
  }

  async submitSnagPhase(
    projectId: number,
    roundId: number,
    dto: SubmitSnagPhaseDto,
    userId: number,
  ) {
    const round = await this.requireRoundById(projectId, roundId);
    if (round.isSkipped) {
      throw new BadRequestException(
        'Skipped snag cycles are already released to the next stage',
      );
    }
    const activeStep = await this.requireActiveVerifierStep(
      projectId,
      round,
      userId,
    );
    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.SUBMITTED;
    round.snagSubmittedAt = new Date();
    round.snagSubmittedById = userId;
    round.snagSubmittedComments = dto.comments ?? null;
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.OPEN;
    round.currentVerifierLevel = activeStep.stepOrder;
    round.currentVerifierLevelName = activeStep.stepName;
    round.levelStatus = SnagRoundLevelStatus.DESNAGGING;
    await this.snagRoundRepo.save(round);
    await this.snagListRepo.update(round.snagListId, {
      overallStatus: SnagListStatus.DESNAGGING,
    });
    return this.getListDetail(projectId, round.snagListId);
  }

  async submitDesnagForApproval(
    projectId: number,
    roundId: number,
    dto: SubmitDesnagApprovalDto,
    userId: number,
  ) {
    const round = await this.requireRoundById(projectId, roundId);
    if (round.isSkipped) {
      throw new BadRequestException(
        'Skipped snag cycles do not need release approval',
      );
    }
    const items = await this.snagItemRepo.find({
      where: { snagRoundId: round.id },
    });
    const unresolved = items.filter(
      (item) =>
        item.status !== SnagItemStatus.CLOSED &&
        item.status !== SnagItemStatus.ON_HOLD,
    );
    if (unresolved.length > 0) {
      throw new BadRequestException(
        'All snag items must be closed or held before release approval',
      );
    }

    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.APPROVAL_PENDING;
    round.desnagReleaseComments = dto.comments ?? null;
    await this.snagRoundRepo.save(round);

    let approval = await this.approvalRepo.findOne({
      where: { snagRoundId: round.id },
      relations: ['steps'],
    });

    if (!approval) {
      const resolution = await this.releaseStrategyService.resolveStrategy(
        projectId,
        {
          projectId,
          moduleCode: 'QUALITY',
          processCode: 'SNAG_RELEASE_APPROVAL',
          documentType: 'SNAG_ROUND_RELEASE',
          amount: 0,
        } as any,
      );

      const resolvedSteps = (
        resolution.matchedStrategy?.resolvedSteps?.length
          ? resolution.matchedStrategy.resolvedSteps
          : [
              {
                levelNo: 1,
                stepName: 'De-snag Release Approval',
                approverMode: ReleaseStrategyApproverMode.USER,
                userId,
                userIds: [userId],
                roleId: null,
              },
            ]
      );

      approval = await this.approvalRepo.save(
        this.approvalRepo.create({
          snagRoundId: round.id,
          projectId,
          currentStepOrder: 1,
          status: SnagReleaseApprovalStatus.PENDING,
          releaseStrategyId: resolution.matchedStrategy?.id ?? null,
          processCode:
            resolution.matchedStrategy?.processCode ??
            'SNAG_RELEASE_APPROVAL',
        }),
      );

      await this.approvalStepRepo.save(
        resolvedSteps.map((step: any, index: number) =>
          this.approvalStepRepo.create({
            approvalId: approval!.id,
            stepOrder: step.levelNo ?? index + 1,
            stepName: step.stepName,
            assignedRoleId: step.roleId ?? null,
            assignedUserId: step.userId ?? null,
            assignedUserIds:
              step.userIds || (step.userId ? [step.userId] : null),
            status:
              (step.levelNo ?? index + 1) === 1
                ? SnagReleaseApprovalStepStatus.PENDING
                : SnagReleaseApprovalStepStatus.WAITING,
          }),
        ),
      );
    }

    return this.getListDetail(projectId, round.snagListId);
  }

  async finalClosureRound(
    projectId: number,
    roundId: number,
    dto: FinalClosureSnagRoundDto,
    userId: number,
  ) {
    return this.closeVerifierLevel(projectId, roundId, dto, userId);
  }

  async closeVerifierLevel(
    projectId: number,
    roundId: number,
    dto: FinalClosureSnagRoundDto,
    userId: number,
    requestedLevelOrder?: number,
  ) {
    const { snagListId } = await this.requireRoundById(projectId, roundId);
    const isAdmin = await this.isAdminUser(userId);
    const event = await this.snagRoundRepo.manager.transaction(async (manager) => {
      const snagList = await manager.getRepository(SnagList).findOne({
        where: { id: snagListId, projectId },
        lock: { mode: 'for_no_key_update' },
      });
      const round = await manager.getRepository(SnagRound).findOne({
        where: { id: roundId, snagListId },
        lock: { mode: 'for_no_key_update' },
      });
      if (!round || !snagList) throw new NotFoundException('Snag round not found');
      return this.persistVerifierClosure(
        manager, projectId, round, snagList, dto, userId, isAdmin, requestedLevelOrder,
      );
    });
    if (event) {
      this.triggerMilestoneRefresh(projectId);
      await this.logAdminSnagOverride(userId, projectId, event.action, roundId, event.details);
    }
    return this.getListDetail(projectId, snagListId);
  }

  private async persistVerifierClosure(
    manager: EntityManager,
    projectId: number,
    round: SnagRound,
    snagList: SnagList,
    dto: FinalClosureSnagRoundDto,
    userId: number,
    isAdmin: boolean,
    requestedLevelOrder?: number,
  ) {
    const closures = manager.getRepository(SnagRoundLevelClosure);
    const steps = manager.getRepository(SnagReleaseApprovalStep);
    const approvals = manager.getRepository(SnagReleaseApproval);
    const rounds = manager.getRepository(SnagRound);
    const lists = manager.getRepository(SnagList);
    if (requestedLevelOrder !== undefined) {
      const previous = await closures.findOneBy({
        snagRoundId: round.id,
        levelOrder: requestedLevelOrder,
      });
      if (previous) {
        const remarks = dto.remarks?.trim() ||
          (dto.closeWithoutPoints === true ? 'Closed without snag points' : null);
        const signature = dto.signatureData?.trim();
        if (previous.closedAt && previous.closedById === userId &&
            previous.remarks === remarks && (!signature || previous.signatureData === signature)) {
          return null;
        }
        throw new ConflictException('This checker level is already closed');
      }
    }
    if (round.finalClosureSignedAt) {
      throw new ConflictException('This snag stage is already closed');
    }
    if (snagList.currentRound !== round.roundNumber) {
      throw new BadRequestException(
        'Only the current snag cycle level can be closed',
      );
    }
    if (round.isSkipped) {
      throw new BadRequestException('Skipped snag cycles do not need level closure');
    }

    const workflow = await this.ensureRoundVerifierWorkflow(projectId, round, userId, manager);
    const activeStep = workflow.activeStep;
    if (!activeStep) {
      throw new BadRequestException('No active checker level is configured');
    }
    if (
      requestedLevelOrder !== undefined &&
      Number(requestedLevelOrder) !== Number(activeStep.stepOrder)
    ) {
      throw new BadRequestException('Only the active checker level can be closed');
    }
    const canAct = await this.canUserActOnStep(projectId, userId, activeStep);
    if (!canAct) {
      throw new BadRequestException(
        `Only the active checker for ${activeStep.stepName} can close this level`,
      );
    }

    const items = await manager.getRepository(SnagItem).find({
      where: { snagRoundId: round.id },
    });
    const levelItems = items.filter(
      (item) => (item.verifierLevelOrder || 1) === activeStep.stepOrder,
    );
    const closedWithoutPoints = levelItems.length === 0;
    if (closedWithoutPoints && dto.closeWithoutPoints !== true) {
      throw new BadRequestException('Confirm closeWithoutPoints to close this level without snag points');
    }
    if (!closedWithoutPoints && dto.closeWithoutPoints === true) {
      throw new ConflictException('Snag points now exist at this level. Refresh and review before closing.');
    }
    const closureRemarks = dto.remarks?.trim() ||
      (closedWithoutPoints ? 'Closed without snag points' : null);
    const unresolved = levelItems.filter(
      (item) => item.status !== SnagItemStatus.CLOSED,
    );
    if (unresolved.length > 0) {
      throw new BadRequestException(
        'All snag points for this checker level must be de-snag confirmed before closure',
      );
    }

    const signer = userId
      ? await this.userRepo.findOne({ where: { id: userId } })
      : null;

    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.SUBMITTED;
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.OPEN;
    round.desnagReleaseComments =
      round.desnagReleaseComments ?? `Level ${activeStep.stepOrder} de-snag completed`;
    round.levelStatus = SnagRoundLevelStatus.COMPLETED;
    round.levelClosedAt = new Date();
    round.levelClosedById = userId || null;
    round.levelClosureSignatureData =
      dto.signatureData?.trim() ||
      signer?.signatureData ||
      signer?.signatureImageUrl ||
      null;
    await closures.upsert(
      {
        snagRoundId: round.id,
        levelOrder: activeStep.stepOrder,
        levelName: activeStep.stepName || `Level ${activeStep.stepOrder}`,
        closedById: userId || null,
        closedAt: round.levelClosedAt,
        signatureData: round.levelClosureSignatureData,
        remarks: closureRemarks,
      },
      ['snagRoundId', 'levelOrder'],
    );

    activeStep.status = SnagReleaseApprovalStepStatus.APPROVED;
    activeStep.actedAt = round.levelClosedAt;
    activeStep.actedByUserId = userId || null;
    activeStep.comments = closureRemarks;
    await steps.save(activeStep);

    const nextStep = workflow.steps.find(
      (step) => step.stepOrder > activeStep.stepOrder,
    );
    if (nextStep) {
      nextStep.status = SnagReleaseApprovalStepStatus.PENDING;
      if (workflow.approval) {
        workflow.approval.currentStepOrder = nextStep.stepOrder;
        await approvals.save(workflow.approval);
      }
      await steps.save(nextStep);
      round.currentVerifierLevel = nextStep.stepOrder;
      round.currentVerifierLevelName = nextStep.stepName;
      round.levelStatus = SnagRoundLevelStatus.READY_PENDING;
      round.levelClosedAt = null;
      round.levelClosedById = null;
      round.levelClosureSignatureData = null;
      round.snagPhaseStatus = SnagRoundSnagPhaseStatus.OPEN;
      round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.LOCKED;
      await rounds.save(round);
      snagList.overallStatus = SnagListStatus.READY_FOR_SNAG;
      await lists.save(snagList);
      return { action: 'CLOSE_LEVEL', details: {
        snagListId: snagList.id,
        roundNumber: round.roundNumber,
        closedLevelOrder: activeStep.stepOrder,
        closedLevelName: activeStep.stepName,
        nextLevelOrder: nextStep.stepOrder,
        nextLevelName: nextStep.stepName,
        closedWithoutPoints,
        actedAsAssignedChecker: !isAdmin ? true : false,
      } };
    }

    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.APPROVED;
    round.desnagReleasedAt = round.desnagReleasedAt ?? round.levelClosedAt;
    round.finalClosureSignedAt = round.levelClosedAt;
    round.finalClosureSignedById = userId || null;
    round.finalClosureSignatureData = round.levelClosureSignatureData;
    round.finalClosureRemarks = closureRemarks;
    await rounds.save(round);

    if (workflow.approval) {
      workflow.approval.status = SnagReleaseApprovalStatus.APPROVED;
      await approvals.save(workflow.approval);
    }

    const maxRoundNumber = await this.getMaxRoundNumber(projectId);
    if (round.roundNumber >= maxRoundNumber) {
      snagList.overallStatus = SnagListStatus.HANDOVER_READY;
      snagList.currentRound = maxRoundNumber;
    } else {
      snagList.currentRound = round.roundNumber;
      snagList.overallStatus = SnagListStatus.RELEASED;
    }

    await lists.save(snagList);
    return { action: 'FINAL_CLOSE_STAGE', details: {
      snagListId: snagList.id,
      roundNumber: round.roundNumber,
      closedLevelOrder: activeStep.stepOrder,
      closedLevelName: activeStep.stepName,
      finalStatus: snagList.overallStatus,
      closedWithoutPoints,
      actedAsAssignedChecker: !isAdmin ? true : false,
    } };
  }

  async skipRound(
    projectId: number,
    roundId: number,
    dto: SkipSnagRoundDto,
    userId: number,
  ) {
    const round = await this.requireRoundById(projectId, roundId);
    const snagList = round.snagList || (await this.requireList(projectId, round.snagListId));
    const isAdmin = await this.isAdminUser(userId);

    if (snagList.currentRound !== round.roundNumber) {
      throw new BadRequestException(
        'Only the current snag cycle can be skipped',
      );
    }
    if (round.isSkipped) {
      throw new BadRequestException('This snag cycle is already skipped');
    }
    if (
      round.snagPhaseStatus !== SnagRoundSnagPhaseStatus.OPEN ||
      round.desnagPhaseStatus !== SnagRoundDesnagPhaseStatus.LOCKED
    ) {
      throw new BadRequestException(
        'Only a fresh snag cycle can be skipped',
      );
    }

    const existingItemCount = await this.snagItemRepo.count({
      where: { snagRoundId: round.id },
    });
    if (existingItemCount > 0 && !isAdmin) {
      throw new BadRequestException(
        'Snag cycle cannot be skipped after snag items have been raised',
      );
    }

    const approvalCount = await this.approvalRepo.count({
      where: { snagRoundId: round.id },
    });
    if (approvalCount > 0 && !isAdmin) {
      throw new BadRequestException(
        'Snag cycle cannot be skipped after release approval has started',
      );
    }

    const now = new Date();
    const reason = dto.reason?.trim() || null;
    round.isSkipped = true;
    round.skippedAt = now;
    round.skippedById = userId;
    round.skipReason = reason;
    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.SUBMITTED;
    round.snagSubmittedAt = now;
    round.snagSubmittedById = userId;
    round.snagSubmittedComments = reason ?? 'Snag cycle skipped';
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.APPROVED;
    round.desnagReleasedAt = now;
    round.desnagReleaseComments = reason ?? 'Snag cycle skipped';
    await this.snagRoundRepo.save(round);

    const maxRoundNumber = await this.getMaxRoundNumber(projectId);
    if (round.roundNumber >= maxRoundNumber) {
      snagList.overallStatus = SnagListStatus.HANDOVER_READY;
      snagList.currentRound = maxRoundNumber;
    } else {
      snagList.currentRound = round.roundNumber;
      snagList.overallStatus = SnagListStatus.RELEASED;
    }

    await this.snagListRepo.save(snagList);
    this.triggerMilestoneRefresh(projectId);
    await this.logAdminSnagOverride(userId, projectId, 'SKIP_ROUND', round.id, {
      snagListId: snagList.id,
      roundNumber: round.roundNumber,
      existingItemCount,
      approvalCount,
      reason,
      finalStatus: snagList.overallStatus,
    });
    return this.getListDetail(projectId, snagList.id);
  }

  async resetRound(
    projectId: number,
    roundId: number,
    dto: ResetSnagRoundDto,
    userId: number,
  ) {
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('Reset reason is required');
    }

    const round = await this.requireRoundById(projectId, roundId);

    await this.snagListRepo.manager.transaction(async (manager) => {
      const txListRepo = manager.getRepository(SnagList);
      const txRoundRepo = manager.getRepository(SnagRound);
      const txItemRepo = manager.getRepository(SnagItem);
      const txPhotoRepo = manager.getRepository(SnagPhoto);

      const snagList = await txListRepo.findOne({
        where: { id: round.snagListId, projectId },
      });
      if (!snagList) {
        throw new NotFoundException('Snag list not found');
      }

      const roundsToDelete = await txRoundRepo.find({
        where: {
          snagListId: snagList.id,
          roundNumber: MoreThanOrEqual(round.roundNumber),
        },
        order: { roundNumber: 'ASC' },
      });
      if (!roundsToDelete.length) {
        throw new NotFoundException('Snag round not found');
      }

      const roundIdsToDelete = roundsToDelete.map((entry) => entry.id);
      const itemsToDelete = roundIdsToDelete.length
        ? await txItemRepo.find({
            where: { snagRoundId: In(roundIdsToDelete) },
          })
        : [];
      const deletedItemIds = new Set(itemsToDelete.map((item) => item.id));

      this.clearChecklistLinksForDeletedItems(snagList, deletedItemIds, userId);

      await txRoundRepo.delete(roundIdsToDelete);

      await txRoundRepo.save(
        txRoundRepo.create({
          snagListId: snagList.id,
          roundNumber: round.roundNumber,
          snagPhaseStatus: SnagRoundSnagPhaseStatus.OPEN,
          desnagPhaseStatus: SnagRoundDesnagPhaseStatus.LOCKED,
          currentVerifierLevel: 1,
          currentVerifierLevelName: null,
          levelStatus: SnagRoundLevelStatus.READY_PENDING,
          initiatedById: userId,
          snagSubmittedAt: null,
          snagSubmittedById: null,
          snagSubmittedComments: null,
          desnagReleasedAt: null,
          desnagReleaseComments: null,
          isSkipped: false,
          skippedAt: null,
          skippedById: null,
          skipReason: null,
        }),
      );

      snagList.currentRound = round.roundNumber;
      snagList.overallStatus = SnagListStatus.SNAGGING;

      await this.openNextRoundWithCarryForwardUsingRepos(
        snagList,
        round.roundNumber,
        {
          snagRoundRepo: txRoundRepo,
          snagItemRepo: txItemRepo,
          snagPhotoRepo: txPhotoRepo,
        },
      );

      await txListRepo.save(snagList);
    });

    this.triggerMilestoneRefresh(projectId);
    await this.logAdminSnagOverride(userId, projectId, 'RESET_ROUND', round.id, {
      snagListId: round.snagListId,
      roundNumber: round.roundNumber,
      reason,
    });
    return this.getListDetail(projectId, round.snagListId);
  }

  async adminResetRoundToUnready(
    projectId: number,
    roundId: number,
    dto: ResetSnagRoundDto,
    userId: number,
  ) {
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('Reset reason is required');
    }
    if (!(await this.isAdminUser(userId))) {
      throw new ForbiddenException('Only Admin can reset a snag stage to unready');
    }

    const round = await this.requireRoundById(projectId, roundId);
    const snagList = round.snagList || (await this.requireList(projectId, round.snagListId));
    const itemCount = await this.snagItemRepo.count({
      where: { snagRoundId: round.id },
    });

    if (round.roundNumber <= 1) {
      await this.snagListRepo.delete(snagList.id);
      await this.logAdminSnagOverride(
        userId,
        projectId,
        'RESET_STAGE_TO_UNREADY',
        round.id,
        {
          snagListId: snagList.id,
          qualityUnitId: snagList.qualityUnitId,
          roundNumber: round.roundNumber,
          deletedItemCount: itemCount,
          deletedList: true,
          reason,
        },
      );
      return { reset: true, deletedList: true };
    }

    await this.snagListRepo.manager.transaction(async (manager) => {
      const txListRepo = manager.getRepository(SnagList);
      const txRoundRepo = manager.getRepository(SnagRound);
      const txItemRepo = manager.getRepository(SnagItem);
      const txApprovalRepo = manager.getRepository(SnagReleaseApproval);
      const txClosureRepo = manager.getRepository(SnagRoundLevelClosure);

      const txList = await txListRepo.findOne({
        where: { id: snagList.id, projectId },
      });
      if (!txList) {
        throw new NotFoundException('Snag list not found');
      }

      const itemsToDelete = await txItemRepo.find({
        where: { snagRoundId: round.id },
      });
      this.clearChecklistLinksForDeletedItems(
        txList,
        new Set(itemsToDelete.map((item) => item.id)),
        userId,
      );

      await txItemRepo.delete({ snagRoundId: round.id });
      await txClosureRepo.delete({ snagRoundId: round.id });
      await txApprovalRepo.delete({ snagRoundId: round.id });
      await txRoundRepo.update(round.id, {
        currentVerifierLevel: 1,
        currentVerifierLevelName: null,
        levelStatus: SnagRoundLevelStatus.READY_PENDING,
        levelClosedAt: null,
        levelClosedById: null,
        levelClosureSignatureData: null,
        snagPhaseStatus: SnagRoundSnagPhaseStatus.OPEN,
        desnagPhaseStatus: SnagRoundDesnagPhaseStatus.LOCKED,
        initiatedById: null,
        snagSubmittedAt: null,
        snagSubmittedById: null,
        snagSubmittedComments: null,
        desnagReleasedAt: null,
        desnagReleaseComments: null,
        finalClosureSignedAt: null,
        finalClosureSignedById: null,
        finalClosureSignatureData: null,
        finalClosureRemarks: null,
        isSkipped: false,
        skippedAt: null,
        skippedById: null,
        skipReason: null,
      });

      txList.currentRound = round.roundNumber - 1;
      txList.overallStatus = SnagListStatus.RELEASED;
      await txListRepo.save(txList);
    });

    this.triggerMilestoneRefresh(projectId);
    await this.logAdminSnagOverride(
      userId,
      projectId,
      'RESET_STAGE_TO_UNREADY',
      round.id,
      {
        snagListId: snagList.id,
        qualityUnitId: snagList.qualityUnitId,
        roundNumber: round.roundNumber,
        deletedItemCount: itemCount,
        deletedList: false,
        reason,
      },
    );
    return this.getListDetail(projectId, snagList.id);
  }

  async advanceApproval(
    projectId: number,
    approvalId: number,
    dto: AdvanceApprovalDto,
    userId: number,
  ) {
    const approval = await this.approvalRepo.findOne({
      where: { id: approvalId, projectId },
      relations: ['steps', 'snagRound', 'snagRound.snagList'],
    });
    if (!approval) throw new NotFoundException('Approval not found');
    if (approval.processCode === 'SNAG_RELEASE_APPROVAL') {
      throw new BadRequestException(
        'Snag verifier levels must be closed with signature from the level closure action',
      );
    }

    const currentStep = (approval.steps || []).find(
      (step) => step.stepOrder === approval.currentStepOrder,
    );
    if (!currentStep) {
      throw new BadRequestException('No pending approval step found');
    }

    const canAct = await this.canUserActOnStep(projectId, userId, currentStep);
    if (!canAct) {
      throw new BadRequestException(
        'You are not assigned to this snag release step',
      );
    }

    currentStep.actedByUserId = userId;
    currentStep.actedAt = new Date();
    currentStep.comments = dto.comments ?? null;

    if (dto.action === 'REJECT') {
      currentStep.status = SnagReleaseApprovalStepStatus.REJECTED;
      approval.status = SnagReleaseApprovalStatus.REJECTED;
      approval.snagRound.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.REJECTED;
      await this.approvalStepRepo.save(currentStep);
      await this.snagRoundRepo.save(approval.snagRound);
      await this.approvalRepo.save(approval);
      return this.getListDetail(projectId, approval.snagRound.snagListId);
    }

    currentStep.status = SnagReleaseApprovalStepStatus.APPROVED;
    await this.approvalStepRepo.save(currentStep);

    const nextStep = (approval.steps || []).find(
      (step) => step.stepOrder === approval.currentStepOrder + 1,
    );
    if (nextStep) {
      nextStep.status = SnagReleaseApprovalStepStatus.PENDING;
      approval.currentStepOrder = nextStep.stepOrder;
      await this.approvalStepRepo.save(nextStep);
      await this.approvalRepo.save(approval);
      return this.getListDetail(projectId, approval.snagRound.snagListId);
    }

    approval.status = SnagReleaseApprovalStatus.APPROVED;
    approval.snagRound.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.APPROVED;
    approval.snagRound.desnagReleasedAt = new Date();
    await this.approvalRepo.save(approval);
    await this.snagRoundRepo.save(approval.snagRound);

    const snagList = approval.snagRound.snagList;
    snagList.currentRound = approval.snagRound.roundNumber;
    snagList.overallStatus = SnagListStatus.DESNAGGING;
    await this.snagListRepo.save(snagList);
    this.triggerMilestoneRefresh(projectId);
    return this.getListDetail(projectId, snagList.id);
  }

  async generateStatusReportPdf(
    projectId: number,
    listId: number,
    roundNumber: number,
  ): Promise<Buffer> {
    const snagList = await this.snagListRepo.findOne({
      where: { id: listId, projectId },
      relations: [
        'qualityUnit',
        'rounds',
        'rounds.items',
        'rounds.items.vendor',
        'rounds.items.photos',
        'rounds.items.raisedBy',
        'rounds.items.rectifiedBy',
        'rounds.items.closedBy',
        'rounds.levelClosures',
        'rounds.levelClosures.closedBy',
        'rounds.approvals',
        'rounds.approvals.steps',
        'rounds.finalClosureSignedBy',
      ],
    });
    if (!snagList) throw new NotFoundException('Snag list not found');

    const round = (snagList.rounds || []).find(
      (item) => item.roundNumber === roundNumber,
    );
    if (!round) throw new NotFoundException('Snag round not found');

    const unit = await this.qualityUnitRepo.findOne({
      where: { id: snagList.qualityUnitId },
      relations: ['floorStructure', 'floorStructure.floor', 'floorStructure.tower', 'rooms'],
    } as any);
    const projectProfile = await this.projectProfileRepo.findOne({
      where: { epsNode: { id: projectId } },
    });
    const companyLogo = this.resolveUploadPath(projectProfile?.companyLogoUrl);
    const projectLogo = this.resolveUploadPath(projectProfile?.projectLogoUrl);

    return this.buildPdfBuffer((doc) => {
      this.writeSnagStatusHeader(doc, {
        projectName: projectProfile?.projectName || `Project ${projectId}`,
        location: [
          (unit as any)?.floorStructure?.tower?.name,
          (unit as any)?.floorStructure?.floor?.name,
          snagList.unitLabel,
        ]
          .filter(Boolean)
          .join(' / '),
        contractor: this.getRoundVendorNames(round),
        date: this.formatDate(new Date()),
        logoPath: companyLogo || projectLogo,
        rightLogoPath: companyLogo && projectLogo !== companyLogo ? projectLogo : null,
      });
      this.writeSnagStatusTable(doc, round);
    });
  }

  private buildPdfBuffer(
    writer: (doc: PDFKit.PDFDocument) => void,
  ): Promise<Buffer> {
    return new Promise((resolvePromise, reject) => {
      const doc = new PDFDocument({ margin: 30, size: 'A4' });
      const buffers: Buffer[] = [];
      const stream = new PassThrough();

      stream.on('data', (chunk) => buffers.push(chunk));
      stream.on('end', () => resolvePromise(Buffer.concat(buffers)));
      stream.on('error', (error) => reject(error));

      doc.pipe(stream);
      writer(doc);
      doc.end();
    });
  }

  private resolveUploadPath(url?: string | null): string | null {
    if (!url) return null;
    try {
      // Some clients persist a full URL. Read only the corresponding local upload.
      const pathname = /^https?:\/\//i.test(url)
        ? new URL(url).pathname
        : url.split(/[?#]/, 1)[0];
      const match = /^\/?uploads\/(.+)$/.exec(pathname);
      if (!match) return null;
      const file = decodeURIComponent(match[1]);
      for (const uploadRoot of new Set([process.env.UPLOAD_DIR, resolve(process.cwd(), 'uploads')])) {
        if (!uploadRoot) continue;
        try {
          const root = realpathSync(uploadRoot);
          const candidate = realpathSync(resolve(root, file));
          const relativePath = relative(root, candidate);
          if (relativePath && relativePath !== '..' && !relativePath.startsWith('..' + sep) &&
              !isAbsolute(relativePath)) return candidate;
        } catch {
          // Existing snag photos may still be in the original upload directory.
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private formatPdfValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return '-';
    return String(value);
  }

  private formatDate(value?: Date | string | null): string {
    if (!value) return '-';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toISOString().slice(0, 10).split('-').reverse().join('-');
  }

  private writeSnagStatusHeader(
    doc: PDFKit.PDFDocument,
    meta: {
      projectName: string;
      location: string;
      contractor: string;
      date: string;
      logoPath: string | null;
      rightLogoPath: string | null;
    },
  ) {
    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const top = 30;

    doc.rect(left, top, 92, 58).stroke('#111827');
    if (meta.logoPath) {
      try {
        doc.image(readFileSync(meta.logoPath), left + 8, top + 8, {
          fit: [76, 42],
          align: 'center',
          valign: 'center',
        });
      } catch {
        doc.font('Helvetica-Bold').fontSize(7).text('PROJECT LOGO', left + 12, top + 24);
      }
    } else {
      doc.font('Helvetica-Bold').fontSize(7).text('PROJECT LOGO', left + 12, top + 24);
    }

    doc.rect(left + 92, top, width - 184, 58).stroke('#111827');
    [21, 39].forEach((offset) => doc.moveTo(left + 92, top + offset)
      .lineTo(left + width - 92, top + offset).stroke('#111827'));
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .text('PURAVANKARA LIMITED/PROVIDENT HOUSING LIMITED', left + 100, top + 9, {
        width: width - 200,
        align: 'center',
      })
      .fontSize(9)
      .text('FORMAT FOR UNIT & COMMON AREA CLEARANCE', left + 100, top + 27, {
        width: width - 200,
        align: 'center',
      })
      .fontSize(8)
      .text('ACTIVITY :SNAGGING & HANDOVER', left + 100, top + 43, {
        width: width - 200,
        align: 'center',
      });

    doc.rect(left + width - 92, top, 92, 58).stroke('#111827');
    if (meta.rightLogoPath) {
      try {
        doc.image(readFileSync(meta.rightLogoPath), left + width - 84, top + 8, {
          fit: [76, 42], align: 'center', valign: 'center',
        });
      } catch {
        // An unreadable optional logo does not block the report.
      }
    }

    let y = top + 58;
    [
      ['Project :', meta.projectName, 'F-QA-09\nRev. No:01', ''],
      ['Location :', meta.location || '-', 'Date:', meta.date],
      ['Contractor :', meta.contractor, '', ''],
    ].forEach((row) => {
      const rightWidth = row[2] ? 108 : 0;
      const labelWidth = 65;
      const valueWidth = width - rightWidth - labelWidth - 5;
      doc.font('Helvetica').fontSize(7.5);
      const rowHeight = Math.max(row[2].includes('\n') ? 28 : 18,
        doc.heightOfString(row[1], { width: valueWidth }) + 10);
      doc.rect(left, y, width, rowHeight).stroke('#111827');
      doc.font('Helvetica-Bold').text(row[0], left + 5, y + 5);
      doc.font('Helvetica').text(row[1], left + labelWidth, y + 5, { width: valueWidth });
      if (row[2]) {
        const divider = left + width - rightWidth;
        doc.moveTo(divider, y).lineTo(divider, y + rowHeight).stroke('#111827');
        doc.text([row[2], row[3]].filter(Boolean).join(' '), divider + 5, y + 5, { width: rightWidth - 10 });
      }
      y += rowHeight;
    });

    doc.rect(left, y, width, 15).stroke('#111827');
    doc.font('Helvetica').fontSize(7.5).text('Note : Please tick appropriate box as per requirements', left + 5, y + 4);
    doc.y = y + 15;
  }

  private writeSnagStatusTable(doc: PDFKit.PDFDocument, round: SnagRound) {
    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const bottom = doc.page.height - doc.page.margins.bottom;
    const levelClosures = [...(round.levelClosures || [])].sort(
      (a, b) => a.levelOrder - b.levelOrder,
    );
    const levels = this.buildVerifierLevels(round, levelClosures).sort(
      (a, b) => b.levelOrder - a.levelOrder,
    );
    const fallbackLevels = levels.length
      ? levels
      : [{ levelOrder: 1, levelName: 'Checker', closure: null }];
    const maxLevelOrder = Math.max(
      ...fallbackLevels.map((level: any) => Number(level.levelOrder || 1)),
    );

    fallbackLevels.forEach((level: any, index: number) => {
      if (index > 0) {
        doc.addPage();
      }
      const levelItems = [...(round.items || [])]
        .filter((item) => (item.verifierLevelOrder || 1) === level.levelOrder)
        .sort((a, b) => {
          const room = this.formatPdfValue(a.roomLabel || 'Common Area').localeCompare(
            this.formatPdfValue(b.roomLabel || 'Common Area'),
            undefined,
            { numeric: true, sensitivity: 'base' },
          );
          if (room !== 0) return room;
          const trade = this.formatPdfValue(a.trade || 'Others').localeCompare(
            this.formatPdfValue(b.trade || 'Others'),
            undefined,
            { numeric: true, sensitivity: 'base' },
          );
          if (trade !== 0) return trade;
          return a.id - b.id;
        });
      const isFinalLevel = level.levelOrder === maxLevelOrder;
      const makerLabel = isFinalLevel ? 'Contractor Engineer' : 'Maker';
      const checkerLabel = isFinalLevel
        ? 'Client QA & QC'
        : 'Checker';

      if (doc.y + 72 > bottom) doc.addPage();
      const sectionY = doc.y + 8;
      doc
        .rect(left, sectionY, width, 28)
        .fillAndStroke('#eef2ff', '#111827');
      doc
        .fillColor('#111827')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(
          `Level ${level.levelOrder}: ${level.levelName || 'Checker'} (${makerLabel} / ${checkerLabel})`,
          left + 8,
          sectionY + 9,
          { width: width - 16 },
        );
      doc.fillColor('#000000');
      doc.y = sectionY + 34;

      this.writeClearanceTable(doc, levelItems, left, width, makerLabel, checkerLabel);
      this.writeSnagActionAuditTable(doc, levelItems, left, width);
      this.writeFinalLevelPhotoComparisonTable(doc, levelItems, left, width);
      this.writeLevelClosureSignature(doc, level.closure || null, checkerLabel);
      if (isFinalLevel) this.writeSnagFinalClosure(doc, round);
      doc.moveDown(0.6);
    });
  }

  private getRoundVendorNames(round: SnagRound) {
    const vendors = Array.from(
      new Set(
        (round.items || [])
          .map((item) => (item.vendorName || item.vendor?.name || '').trim())
          .filter(Boolean),
      ),
    ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    return vendors.length ? vendors.join(', ') : '-';
  }

  private writeClearanceTable(
    doc: PDFKit.PDFDocument,
    items: SnagItem[],
    left: number,
    width: number,
    maker: string,
    checker: string,
  ) {
    const bottom = doc.page.height - doc.page.margins.bottom;
    const widths = [0.06, 0.46, 0.075, 0.075, 0.075, 0.075, 0.18].map((ratio) => width * ratio);
    const xs = this.getTableXs(left, widths);
    const border = '#111827';
    const drawHeader = () => {
      const y = doc.y;
      doc.lineWidth(0.6).rect(left, y, width, 42).stroke(border);
      [1, 2, 6].forEach((i) => doc.moveTo(xs[i], y).lineTo(xs[i], y + 42).stroke(border));
      doc.moveTo(xs[2], y + 14).lineTo(xs[6], y + 14).stroke(border);
      doc.moveTo(xs[2], y + 28).lineTo(xs[6], y + 28).stroke(border);
      doc.moveTo(xs[4], y + 14).lineTo(xs[4], y + 42).stroke(border);
      [3, 5].forEach((i) => doc.moveTo(xs[i], y + 28).lineTo(xs[i], y + 42).stroke(border));
      const label = (text: string, i: number, span: number, top: number) =>
        doc.font('Helvetica-Bold').fontSize(7).text(text, xs[i] + 2, y + top, {
          width: widths.slice(i, i + span).reduce((sum, cell) => sum + cell, 0) - 4,
          align: 'center',
          lineBreak: false,
        });
      label('Sl No', 0, 1, 17);
      label('Clearance Points / Rectification Points', 1, 1, 17);
      label('Rectification Points attended to', 2, 4, 4);
      label(maker, 2, 2, 18);
      label(checker, 4, 2, 18);
      ['Yes', 'No', 'Yes', 'No'].forEach((text, i) => label(text, i + 2, 1, 32));
      label('Remarks', 6, 1, 17);
      doc.y = y + 42;
    };
    const pageBreak = () => { doc.addPage(); drawHeader(); };
    if (doc.y + 68 > bottom) doc.addPage();
    drawHeader();
    if (!items.length) {
      this.drawSnagEvidenceEmptyRow(doc, left, width, 'No snag points raised at this level');
      return;
    }

    let lastRoom: string | undefined;
    let lastActivity: string | undefined;
    items.forEach((item, index) => {
      const room = item.roomLabel || 'Common Area';
      const activity = item.trade || 'Others';
      const roomChanged = room !== lastRoom;
      const heading = [
        roomChanged ? { text: room, indent: 5 } : null,
        roomChanged || activity !== lastActivity ? { text: activity, indent: 14 } : null,
      ].filter((entry) => entry !== null);
      lastRoom = room;
      lastActivity = activity;

      doc.font('Helvetica').fontSize(7.5);
      const point = [item.defectTitle, item.defectDescription].filter(Boolean).join(' - ');
      const remarks = [
        item.rectificationNotes,
        item.lastNotSatisfactoryRemarks && `Not satisfactory: ${item.lastNotSatisfactoryRemarks}`,
        item.holdReason,
        item.closureRemarks,
      ].filter(Boolean).join('\n');
      const points = this.wrapClearanceCell(doc, point, widths[1] - 28);
      const notes = this.wrapClearanceCell(doc, remarks, widths[6] - 10);
      const rectified = item.status === SnagItemStatus.RECTIFIED || item.status === SnagItemStatus.CLOSED;
      const rejected = Boolean(item.lastNotSatisfactoryAt || item.lastNotSatisfactoryRemarks);
      const marks = [rectified, !rectified && rejected, item.status === SnagItemStatus.CLOSED,
        item.status !== SnagItemStatus.CLOSED && rejected];

      let offset = 0;
      const lineCount = Math.max(points.length, notes.length, 1);
      while (offset < lineCount) {
        const headings = offset === 0 ? heading : [];
        doc.font('Helvetica-Bold').fontSize(7.5);
        const headingLines = headings.flatMap(({ text, indent }) =>
          this.wrapClearanceCell(doc, text, widths[1] - indent - 5).map((line) => ({ line, indent })),
        );
        const headingHeight = headingLines.length * 11;
        if (bottom - doc.y < headingHeight + 28) pageBreak();
        const slice = Math.min(lineCount - offset, Math.floor((bottom - doc.y - headingHeight - 10) / 11));
        const y = doc.y;
        const height = headingHeight + slice * 11 + 10;
        doc.rect(left, y, width, height).stroke(border);
        xs.slice(1).forEach((x) => doc.moveTo(x, y).lineTo(x, y + height).stroke(border));
        headingLines.forEach(({ line, indent }, i) =>
          doc.font('Helvetica-Bold').text(line, xs[1] + indent, y + 5 + i * 11, { lineBreak: false }),
        );
        doc.font('Helvetica').fontSize(7.5);
        const rowTop = y + headingHeight;
        doc.text(String(index + 1), xs[0] + 2, rowTop + 5, { width: widths[0] - 4, align: 'center', lineBreak: false });
        points.slice(offset, offset + slice).forEach((line, i) =>
          doc.text(line, xs[1] + 23, rowTop + 5 + i * 11, { lineBreak: false }),
        );
        notes.slice(offset, offset + slice).forEach((line, i) =>
          doc.text(line, xs[6] + 5, rowTop + 5 + i * 11, { lineBreak: false }),
        );
        if (offset === 0) marks.forEach((mark, i) => {
          if (mark) this.drawPdfCheckbox(doc, xs[i + 2], rowTop - 2, widths[i + 2], true);
        });
        doc.y = y + height;
        offset += slice;
        if (offset < lineCount) pageBreak();
      }
    });
  }

  private wrapClearanceCell(doc: PDFKit.PDFDocument, text: string, width: number) {
    const lines: string[] = [];
    for (const paragraph of text.split(/\r?\n/)) {
      let line = '';
      for (const word of paragraph.trim().split(/\s+/)) {
        if (line && doc.widthOfString(`${line} ${word}`) > width) {
          lines.push(line);
          line = '';
        }
        if (doc.widthOfString(word) <= width) {
          line = line ? `${line} ${word}` : word;
          continue;
        }
        for (const character of word) {
          if (line && doc.widthOfString(line + character) > width) {
            lines.push(line);
            line = '';
          }
          line += character;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  private writeSnagActionAuditTable(
    doc: PDFKit.PDFDocument, items: SnagItem[], left: number, width: number,
  ) {
    if (!items.length) return;
    const bottom = doc.page.height - doc.page.margins.bottom;
    const widths = [0.09, 0.30, 0.305, 0.305].map((ratio) => width * ratio);
    const xs = this.getTableXs(left, widths);
    const heading = () => {
      const y = doc.y + 7;
      doc.font('Helvetica-Bold').fontSize(8).text('Point Action History', left + 4, y);
      doc.rect(left, y + 15, width, 18).stroke('#111827');
      ['Sl No', 'Raised by / at', 'Rectified by / at', 'Closed by / at'].forEach((label, i) => {
        if (i) doc.moveTo(xs[i], y + 15).lineTo(xs[i], y + 33).stroke('#111827');
        doc.fontSize(7.5).text(label, xs[i] + 4, y + 20, { lineBreak: false });
      });
      doc.y = y + 33;
    };
    const formatTime = (value?: Date | string | null) => {
      const date = value == null ? null : new Date(value);
      return date && Number.isFinite(date.getTime()) ? `${this.formatDate(date)} ${date.toISOString().slice(11, 19)} UTC` : '-';
    };
    const actorTime = (name: string | null, time?: Date | string | null) =>
      time || name ? `${name || '-'}\n${formatTime(time)}` : '-';
    if (doc.y + 56 > bottom) doc.addPage();
    heading();
    items.forEach((item, index) => {
      const earlier = (item.rectificationHistory || []).map((entry) =>
        `Previous attempt: ${actorTime(entry.rectifiedByName, entry.rectifiedAt)}\n` +
        `Rejected by: ${actorTime(entry.rejectedByName, entry.rejectedAt)}` +
        (entry.rectificationNotes ? `\nRectification: ${entry.rectificationNotes}` : '') +
        (entry.remarks ? `\nRejection: ${entry.remarks}` : ''),
      );
      const current = actorTime(this.getSnagActorName(item.rectifiedBy), item.rectifiedAt);
      doc.font('Helvetica').fontSize(7.5);
      const cells = [
        [String(index + 1)],
        this.wrapClearanceCell(doc, actorTime(this.getSnagActorName(item.raisedBy), item.raisedAt), widths[1] - 8),
        this.wrapClearanceCell(doc, [current, ...earlier].join('\n'), widths[2] - 8),
        this.wrapClearanceCell(doc, actorTime(this.getSnagActorName(item.closedBy), item.closedAt), widths[3] - 8),
      ];
      const lineCount = Math.max(...cells.map((cell) => cell.length));
      for (let offset = 0; offset < lineCount;) {
        if (doc.y + 19 > bottom) { doc.addPage(); heading(); }
        const count = Math.min(lineCount - offset, Math.floor((bottom - doc.y - 8) / 11));
        const y = doc.y;
        const height = count * 11 + 8;
        doc.rect(left, y, width, height).stroke('#111827');
        xs.slice(1).forEach((x) => doc.moveTo(x, y).lineTo(x, y + height).stroke('#111827'));
        doc.font('Helvetica').fontSize(7.5);
        cells.forEach((cell, i) => {
          (i ? cell.slice(offset, offset + count) : cell).forEach((line, j) =>
            doc.text(line, xs[i] + 4, y + 4 + j * 11, { lineBreak: false }),
          );
        });
        doc.y = y + height;
        offset += count;
      }
    });
  }

  private drawSnagEvidenceEmptyRow(doc: PDFKit.PDFDocument, left: number, width: number, text: string) {
    const y = doc.y;
    doc.rect(left, y, width, 26).stroke('#111827');
    doc.font('Helvetica-Oblique').fontSize(7).text(text, left + 8, y + 9, { width: width - 16 });
    doc.y = y + 26;
  }

  private writeFinalLevelPhotoComparisonTable(
    doc: PDFKit.PDFDocument,
    items: SnagItem[],
    left: number,
    width: number,
  ) {
    const itemsWithPhotos = items.map((item, index) => ({
      item,
      serial: index + 1,
      photos: [SnagPhotoType.BEFORE, SnagPhotoType.AFTER, SnagPhotoType.CLOSURE]
        .map((type) => this.getItemPhotos(item, type)),
    })).filter(({ photos }) => photos.some((group) => group.length));
    if (!itemsWithPhotos.length) return;
    const bottom = doc.page.height - doc.page.margins.bottom;
    const widths = [28, 141, (width - 169) / 3, (width - 169) / 3, (width - 169) / 3];
    const drawHeader = () => {
      if (doc.y + 115 > bottom) doc.addPage();
      doc.moveDown(0.7);
      doc.font('Helvetica-Bold').fontSize(8).text('Photo Comparison', left, doc.y, {
        width,
      });
      doc.moveDown(0.25);
      const y = doc.y;
      const xs = this.getTableXs(left, widths);
      doc.rect(left, y, width, 26).stroke('#111827');
      xs.slice(1).forEach((x) => doc.moveTo(x, y).lineTo(x, y + 26).stroke('#111827'));
      ['Sl', 'Room / Activity / Point', 'Snagged', 'Rectified', 'De-snag Confirmed'].forEach(
        (label, index) => {
          doc.font('Helvetica-Bold').fontSize(6.5).text(label, xs[index] + 3, y + 8, {
            width: widths[index] - 6,
            align: index >= 2 ? 'center' : 'left',
          });
        },
      );
      doc.y = y + 26;
    };

    drawHeader();
    for (const { item, serial, photos } of itemsWithPhotos) {
      const maxPhotos = Math.max(...photos.map((group) => group.length));
      for (let offset = 0; offset < maxPhotos; offset += 3) {
        const rowHeight = 70;
        if (doc.y + rowHeight > bottom) {
          doc.addPage();
          drawHeader();
        }
        this.drawFinalPhotoComparisonRow(
          doc, left, width, widths, serial, item,
          photos.map((group) => group.slice(offset, offset + 3)),
          rowHeight,
        );
      }
    }
  }

  private drawFinalPhotoComparisonRow(
    doc: PDFKit.PDFDocument,
    left: number,
    tableWidth: number,
    widths: number[],
    serial: number,
    item: SnagItem,
    photos: SnagPhoto[][],
    height: number,
  ) {
    const y = doc.y;
    const xs = this.getTableXs(left, widths);
    doc.rect(left, y, tableWidth, height).stroke('#9ca3af');
    xs.slice(1).forEach((x) => doc.moveTo(x, y).lineTo(x, y + height).stroke('#9ca3af'));
    doc.font('Helvetica').fontSize(6.7).text(String(serial), xs[0] + 3, y + 8, {
      width: widths[0] - 6,
      align: 'center',
    });
    const label = [
      item.roomLabel || 'Common Area',
      item.trade || 'Others',
      item.defectDescription
        ? `${item.defectTitle}: ${item.defectDescription}`
        : item.defectTitle,
    ].join('\n');
    doc.font('Helvetica').fontSize(6.2).text(label, xs[1] + 4, y + 7, {
      width: widths[1] - 8,
      height: height - 12,
      ellipsis: true,
    });
    photos.forEach((group, i) => {
      this.drawPdfPhotoGrid(doc, group, xs[i + 2] + 4, y + 8, widths[i + 2] - 8, height - 16);
    });
    doc.y = y + height;
  }



  private drawPdfPhotoGrid(
    doc: PDFKit.PDFDocument,
    photos: SnagPhoto[],
    x: number,
    y: number,
    width: number,
    height: number,
  ) {
    if (!photos.length) {
      doc.font('Helvetica-Oblique').fontSize(5.8).text('No photos', x, y + 8, {
        width,
        align: 'center',
      });
      return;
    }
    const gap = 3;
    const cellWidth = (width - gap * 2) / 3;
    photos.forEach((photo, index) => {
      const px = x + index * (cellWidth + gap);
      doc.rect(px, y, cellWidth, height).stroke('#d1d5db');
      const path = this.resolveUploadPath(photo.fileUrl);
      if (path) {
        try {
          doc.image(readFileSync(path), px + 1, y + 1, {
            fit: [cellWidth - 2, height - 2],
            align: 'center',
            valign: 'center',
          });
          return;
        } catch {
          // fall through to text placeholder
        }
      }
      doc.font('Helvetica').fontSize(5.2).text('Photo unavailable', px + 2, y + 10, {
        width: cellWidth - 4,
        align: 'center',
      });
    });
  }

  private writeLevelClosureSignature(
    doc: PDFKit.PDFDocument,
    closure: SnagRoundLevelClosure | null,
    checkerLabel: string,
  ) {
    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const identity = [
      `Closed By: ${this.getUserDisplayName(closure?.closedBy)}`,
      closure?.closedBy?.designation,
      `Date: ${closure?.closedAt ? `${this.formatDate(closure.closedAt)} ${new Date(closure.closedAt).toISOString().slice(11, 16)} UTC` : '-'}`,
      `Remarks: ${this.formatPdfValue(closure?.remarks)}`,
    ].filter(Boolean).join('\n');
    doc.font('Helvetica').fontSize(6.5);
    const height = Math.min(160, Math.max(58, doc.heightOfString(identity, { width: width / 2 - 12 }) + 28));
    if (doc.y + height + 4 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
    }
    const y = doc.y + 4;
    doc.rect(left, y, width, height).stroke('#111827');
    doc.font('Helvetica-Bold').fontSize(7).text(`${checkerLabel} Level Closure`, left + 8, y + 8, {
      width: width / 2,
    });
    doc.font('Helvetica').fontSize(6.5).text(
      identity,
      left + 8,
      y + 22,
      { width: width / 2 - 12, height: height - 25, ellipsis: true },
    );
    const signature = closure?.signatureData;
    const signaturePath = this.resolveUploadPath(signature);
    if (signature?.startsWith('data:image/')) {
      try {
        doc.image(Buffer.from(signature.split(',')[1], 'base64'), left + width - 154, y + 12, {
          fit: [134, 34],
        });
      } catch {
        doc.font('Helvetica-Oblique').text('Digital signature recorded', left + width - 154, y + 26);
      }
    } else if (signaturePath) {
      try {
        doc.image(readFileSync(signaturePath), left + width - 154, y + 12, {
          fit: [134, 34],
        });
      } catch {
        doc.font('Helvetica-Oblique').text('Digital signature recorded', left + width - 154, y + 26);
      }
    } else {
      doc.font('Helvetica-Oblique').fontSize(6.5).text('Signature pending', left + width - 154, y + 26);
    }
    doc.y = y + height;
  }

  private getTableXs(left: number, widths: number[]) {
    return widths.reduce<number[]>((acc, width, index) => {
      acc.push(index === 0 ? left : acc[index - 1] + widths[index - 1]);
      return acc;
    }, []);
  }

  private getItemPhotos(item: SnagItem, type: SnagPhotoType) {
    return (item.photos || []).filter((photo) => photo.type === type);
  }

  private drawPdfCheckbox(
    doc: PDFKit.PDFDocument,
    x: number,
    y: number,
    width: number,
    checked: boolean,
  ) {
    const boxSize = 9;
    const boxX = x + (width - boxSize) / 2;
    const boxY = y + 8;
    doc.rect(boxX, boxY, boxSize, boxSize).stroke('#111827');
    if (checked) {
      doc
        .lineWidth(1.2)
        .moveTo(boxX + 1.8, boxY + 4.8)
        .lineTo(boxX + 3.8, boxY + 7)
        .lineTo(boxX + 7.5, boxY + 2.2)
        .stroke('#111827')
        .lineWidth(1);
    }
  }

  private writeSnagFinalClosure(doc: PDFKit.PDFDocument, round: SnagRound) {
    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const height = 88;
    if (doc.y + height + 12 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
    }
    const y = doc.y + 12;
    doc.rect(left, y, width, height).stroke('#111827');
    doc.font('Helvetica-Bold').fontSize(8).text(
      `Final Closure and Sign Off - Snag ${round.roundNumber}`,
      left + 8,
      y + 8,
      { width: width - 16 },
    );
    doc.font('Helvetica').fontSize(7.5).text(
      `Closure Status: ${round.finalClosureSignedAt ? 'Signed by Checker' : 'Pending Checker Signoff'}`,
      left + 8,
      y + 26,
      { width: width / 2 - 16 },
    );
    doc.text(`Date: ${this.formatDate(round.finalClosureSignedAt)}`, left + width / 2, y + 26, {
      width: width / 2 - 8,
    });
    doc.text(
      `Checker: ${this.getUserDisplayName(round.finalClosureSignedBy)}`,
      left + 8,
      y + 42,
      { width: width / 2 - 16 },
    );
    doc.text(`Remarks: ${this.formatPdfValue(round.finalClosureRemarks)}`, left + width / 2, y + 42, {
      width: width / 2 - 8,
    });

    const signature = round.finalClosureSignatureData;
    const signaturePath = this.resolveUploadPath(signature);
    if (signature?.startsWith('data:image/')) {
      try {
        const data = signature.split(',')[1];
        doc.image(Buffer.from(data, 'base64'), left + width - 150, y + 54, {
          fit: [130, 26],
        });
      } catch {
        doc.font('Helvetica-Oblique').text('Digital signature recorded', left + width - 150, y + 62);
      }
    } else if (signaturePath) {
      try {
        doc.image(readFileSync(signaturePath), left + width - 150, y + 54, {
          fit: [130, 26],
        });
      } catch {
        doc.font('Helvetica-Oblique').text('Digital signature recorded', left + width - 150, y + 62);
      }
    } else if (round.finalClosureSignedAt) {
      doc.font('Helvetica-Oblique').text('Digital signature recorded', left + width - 150, y + 62);
    }
  }

  private getUserDisplayName(user?: User | null) {
    return this.getSnagActorName(user) || '-';
  }

  private getSnagActorName(user?: User | null) {
    const displayName = user?.displayName?.trim();
    const username = user?.username?.trim();
    return displayName || (username && !/^\+?[\d ().-]+$/.test(username) && !username.includes('@') ? username : null);
  }

  private serializeSignoffUser(user?: User | null) {
    return user ? { id: user.id, displayName: this.getSnagActorName(user), designation: user.designation } : null;
  }

  private canRaiseInRound(round: SnagRound) {
    return !round.isSkipped && !round.finalClosureSignedAt &&
      (round.snagPhaseStatus === SnagRoundSnagPhaseStatus.OPEN || this.canReopenRoundBeforeFinalClosure(round));
  }

  private serializeRound(round: SnagRound) {
    const levelClosures = [...(round.levelClosures || [])].sort(
      (a, b) => a.levelOrder - b.levelOrder,
    ).map((closure) => ({ ...closure, closedBy: this.serializeSignoffUser(closure.closedBy) }));
    const verifierLevels = this.buildVerifierLevels(round, levelClosures);
    const activeVerifierLevel =
      verifierLevels.find((level) => level.isActive) || verifierLevels[0] || null;
    const activeLevelItems = (round.items || []).filter(
      (item) =>
        (item.verifierLevelOrder || 1) ===
        (activeVerifierLevel?.levelOrder || round.currentVerifierLevel || 1),
    );
    const activeLevelHasItems = activeLevelItems.length > 0;
    const activeLevelAllClosed =
      activeLevelHasItems &&
      activeLevelItems.every((item) => item.status === SnagItemStatus.CLOSED);
    return {
      ...round,
      finalClosureSignedBy: this.serializeSignoffUser(round.finalClosureSignedBy),
      verifierLevels,
      activeVerifierLevel,
      levelClosures,
      canRaiseSnag: this.canRaiseInRound(round),
      canRectify: !round.isSkipped && !round.finalClosureSignedAt,
      canConfirmDesnag:
        !round.isSkipped &&
        !round.finalClosureSignedAt &&
        activeLevelItems.some((item) => item.status === SnagItemStatus.RECTIFIED),
      canCloseWithoutPoints:
        !round.isSkipped && !round.finalClosureSignedAt &&
        Boolean(activeVerifierLevel?.isActive) && !activeLevelHasItems,
      canCloseLevel: !round.isSkipped && !round.finalClosureSignedAt && activeLevelAllClosed,
      canFinalCloseStage:
        !round.isSkipped &&
        !round.finalClosureSignedAt &&
        activeLevelAllClosed &&
        Boolean(
          activeVerifierLevel &&
            activeVerifierLevel.levelOrder ===
              verifierLevels[verifierLevels.length - 1]?.levelOrder,
        ),
      items: [...(round.items || [])]
        .sort((a, b) => this.getStatusSortOrder(a.status) - this.getStatusSortOrder(b.status))
        .map((item) => this.serializeItem(item)),
      approvals: [...(round.approvals || [])].map((approval) => ({
        ...approval,
        steps: [...(approval.steps || [])].sort(
          (a, b) => a.stepOrder - b.stepOrder,
        ),
      })),
    };
  }

  private serializeItem(item: SnagItem) {
    const photos = item.photos || [];
    const { raisedBy, rectifiedBy, closedBy, raisedByVerifierUser, lastNotSatisfactoryBy, ...fields } = item;
    return {
      ...fields,
      raisedByName: this.getSnagActorName(raisedBy),
      rectifiedByName: this.getSnagActorName(rectifiedBy),
      closedByName: this.getSnagActorName(closedBy),
      rectificationHistory: item.rectificationHistory || [],
      beforePhotos: photos.filter((photo) => photo.type === SnagPhotoType.BEFORE),
      afterPhotos: photos.filter((photo) => photo.type === SnagPhotoType.AFTER),
      closurePhotos: photos.filter(
        (photo) => photo.type === SnagPhotoType.CLOSURE,
      ),
      snaggedPhotos: photos.filter((photo) => photo.type === SnagPhotoType.BEFORE),
      rectifiedPhotos: photos.filter((photo) => photo.type === SnagPhotoType.AFTER),
      desnagConfirmedPhotos: photos.filter(
        (photo) => photo.type === SnagPhotoType.CLOSURE,
      ),
    };
  }

  private getStatusSortOrder(status: SnagItemStatus) {
    switch (status) {
      case SnagItemStatus.OPEN:
        return 0;
      case SnagItemStatus.ON_HOLD:
        return 1;
      case SnagItemStatus.RECTIFIED:
        return 2;
      case SnagItemStatus.CLOSED:
        return 3;
      default:
        return 4;
    }
  }

  private async getPhotoRequirementConfig(
    projectId: number,
    roundNumber: number,
  ) {
    const step = await this.processStepRepo.findOne({
      where: { projectId, workflowSerialNo: roundNumber },
    });

    return {
      raisePhotoRequired: step?.raisePhotoRequired ?? false,
      rectificationPhotoRequired: step?.rectificationPhotoRequired ?? false,
      desnagCompletionPhotoRequired:
        step?.desnagCompletionPhotoRequired ?? false,
    };
  }

  private async openDesnagWhenAllRectified(
    projectId: number,
    snagList: SnagList,
    round: SnagRound,
    userId: number,
  ) {
    const items = await this.snagItemRepo.find({
      where: { snagRoundId: round.id },
    });
    const levelItems = items.filter(
      (item) => (item.verifierLevelOrder || 1) === (round.currentVerifierLevel || 1),
    );
    if (!levelItems.length) return;

    const allReadyForChecker = levelItems.every(
      (item) =>
        item.status === SnagItemStatus.RECTIFIED ||
        item.status === SnagItemStatus.CLOSED ||
        item.status === SnagItemStatus.ON_HOLD,
    );
    if (!allReadyForChecker) return;

    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.SUBMITTED;
    round.snagSubmittedAt = round.snagSubmittedAt ?? new Date();
    round.snagSubmittedById = round.snagSubmittedById ?? userId;
    round.snagSubmittedComments =
      round.snagSubmittedComments ?? 'All snag points rectified';
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.OPEN;
    round.levelStatus = SnagRoundLevelStatus.DESNAGGING;
    await this.snagRoundRepo.save(round);

    snagList.overallStatus = SnagListStatus.DESNAGGING;
    await this.snagListRepo.save(snagList);
  }

  private async advanceRoundIfAllDesnagCompleted(
    projectId: number,
    snagList: SnagList,
    round: SnagRound,
  ) {
    const items = await this.snagItemRepo.find({
      where: { snagRoundId: round.id },
    });
    const levelItems = items.filter(
      (item) => (item.verifierLevelOrder || 1) === (round.currentVerifierLevel || 1),
    );
    if (!levelItems.length) return;

    const allCompleted = levelItems.every(
      (item) => item.status === SnagItemStatus.CLOSED,
    );
    if (!allCompleted) return;

    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.SUBMITTED;
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.OPEN;
    round.desnagReleaseComments =
      round.desnagReleaseComments ?? 'All active-level de-snag points completed';
    round.levelStatus = SnagRoundLevelStatus.DESNAGGING;
    await this.snagRoundRepo.save(round);

    snagList.currentRound = round.roundNumber;
    snagList.overallStatus = SnagListStatus.DESNAGGING;
    await this.snagListRepo.save(snagList);
    this.triggerMilestoneRefresh(projectId);
  }

  private canReopenRoundBeforeFinalClosure(round: SnagRound) {
    return (
      !round.finalClosureSignedAt &&
      !round.isSkipped &&
      [
        SnagRoundDesnagPhaseStatus.OPEN,
        SnagRoundDesnagPhaseStatus.APPROVAL_PENDING,
        SnagRoundDesnagPhaseStatus.APPROVED,
        SnagRoundDesnagPhaseStatus.REJECTED,
      ].includes(round.desnagPhaseStatus)
    );
  }

  private async reopenRoundForAdditionalSnags(round: SnagRound, rounds: Repository<SnagRound>) {
    round.snagPhaseStatus = SnagRoundSnagPhaseStatus.OPEN;
    round.snagSubmittedAt = null;
    round.snagSubmittedById = null;
    round.snagSubmittedComments = null;
    round.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.OPEN;
    round.desnagReleasedAt = null;
    round.desnagReleaseComments =
      'Additional snag point raised before final closure';
    await rounds.save(round);
  }

  private async openNextRoundWithCarryForward(
    snagList: SnagList,
    nextRoundNumber: number,
  ) {
    await this.openNextRoundWithCarryForwardUsingRepos(
      snagList,
      nextRoundNumber,
      {
        snagRoundRepo: this.snagRoundRepo,
        snagItemRepo: this.snagItemRepo,
        snagPhotoRepo: this.snagPhotoRepo,
      },
    );
  }

  private async attachChecklistItemToSnag(
    snagListId: number,
    checklistItemId: string,
    snagItemId: number,
    userId: number,
    lists = this.snagListRepo,
  ) {
    const snagList = await lists.findOne({
      where: { id: snagListId },
    });
    if (!snagList) return;

    let changed = false;
    snagList.commonChecklist = this.normalizeChecklistItems(
      snagList.commonChecklist,
    ).map((item) => {
      if (item.id !== checklistItemId) return item;
      changed = true;
      return {
        ...item,
        status: 'IDENTIFIED',
        linkedSnagItemId: snagItemId,
        updatedAt: new Date().toISOString(),
        updatedById: userId,
      };
    });

    if (changed) {
      await lists.save(snagList);
    }
  }

  private async syncChecklistStatusForSnag(
    snagListId: number,
    snagItemId: number,
    status: SnagCommonChecklistStatus,
    userId: number | null,
  ) {
    const snagList = await this.snagListRepo.findOne({
      where: { id: snagListId },
    });
    if (!snagList) return;

    let changed = false;
    snagList.commonChecklist = this.normalizeChecklistItems(
      snagList.commonChecklist,
    ).map((item) => {
      if (item.linkedSnagItemId !== snagItemId) return item;
      changed = true;
      return {
        ...item,
        status,
        updatedAt: new Date().toISOString(),
        updatedById: userId,
      };
    });

    if (changed) {
      await this.snagListRepo.save(snagList);
    }
  }

  private async sanitizeChecklistItems(
    snagList: SnagList,
    items: UpdateSnagCommonChecklistDto['items'],
    userId: number,
  ): Promise<SnagCommonChecklistItem[]> {
    const rooms = await this.qualityRoomRepo.find({
      where: { unitId: snagList.qualityUnitId },
    });
    const roomById = new Map<number, QualityRoom>(rooms.map((room) => [room.id, room]));
    const now = new Date().toISOString();
    const sanitized: SnagCommonChecklistItem[] = [];

    for (const [index, item] of (items || []).entries()) {
      const title = item.title?.trim();
      if (!title) continue;

      const room =
        item.qualityRoomId != null
          ? roomById.get(Number(item.qualityRoomId))
          : null;
      if (item.qualityRoomId != null && !room) {
        throw new BadRequestException(
          `Checklist room ${item.qualityRoomId} does not belong to this unit`,
        );
      }

      const rawStatus = (item.status || 'NA').toUpperCase();
      const status: SnagCommonChecklistStatus =
        rawStatus === 'IDENTIFIED' ||
        rawStatus === 'RECTIFIED' ||
        rawStatus === 'NA'
          ? (rawStatus as SnagCommonChecklistStatus)
          : 'NA';

      sanitized.push({
        id: item.id?.trim() || randomUUID(),
        title,
        qualityRoomId: room?.id ?? null,
        roomLabel: room?.name ?? item.roomLabel?.trim() ?? null,
        trade: item.trade?.trim() || null,
        sequence:
          typeof item.sequence === 'number' && Number.isFinite(item.sequence)
            ? item.sequence
            : index,
        status,
        remarks: item.remarks?.trim() || null,
        linkedSnagItemId:
          typeof item.linkedSnagItemId === 'number' &&
          Number.isFinite(item.linkedSnagItemId)
            ? item.linkedSnagItemId
            : null,
        updatedAt: now,
        updatedById: userId,
      });
    }

    return sanitized
      .sort((a, b) => a.sequence - b.sequence)
      .map((item, index) => ({
        ...item,
        sequence: index,
      }));
  }

  private normalizeChecklistItems(
    items: SnagCommonChecklistItem[] | null | undefined,
  ) {
    return [...(items || [])]
      .filter((item) => item && typeof item.title === 'string' && item.title.trim())
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
      .map((item, index) => ({
        id: item.id || randomUUID(),
        title: item.title.trim(),
        qualityRoomId:
          typeof item.qualityRoomId === 'number' ? item.qualityRoomId : null,
        roomLabel: item.roomLabel?.trim() || null,
        trade: item.trade?.trim() || null,
        sequence: typeof item.sequence === 'number' ? item.sequence : index,
        status:
          item.status === 'IDENTIFIED' ||
          item.status === 'RECTIFIED' ||
          item.status === 'NA'
            ? item.status
            : 'NA',
        remarks: item.remarks?.trim() || null,
        linkedSnagItemId:
          typeof item.linkedSnagItemId === 'number'
            ? item.linkedSnagItemId
            : null,
        updatedAt: item.updatedAt || null,
        updatedById:
          typeof item.updatedById === 'number' ? item.updatedById : null,
      }));
  }

  private async savePhotos(
    snagItemId: number,
    urls: string[],
    type: SnagPhotoType,
    photos = this.snagPhotoRepo,
  ) {
    if (!urls.length) return;
    await photos.save(
      urls.map((url) =>
        photos.create({
          snagItemId,
          type,
          fileUrl: url,
        }),
      ),
    );
  }

  private async resolveRoomForList(
    snagList: SnagList,
    roomId?: number | null,
  ) {
    if (!roomId) return null;
    const room = await this.qualityRoomRepo.findOne({
      where: { id: roomId, unitId: snagList.qualityUnitId },
    });
    if (!room) {
      throw new BadRequestException('Selected room does not belong to this unit');
    }
    return room;
  }

  private async requireBulkItems(projectId: number, itemIds: number[]) {
    const items = await this.snagItemRepo.find({
      where: { id: In(itemIds) },
      relations: ['snagList'],
    });
    if (items.length !== itemIds.length) {
      throw new NotFoundException('One or more snag items were not found');
    }
    const invalid = items.find((item) => item.snagList?.projectId !== projectId);
    if (invalid) {
      throw new BadRequestException(
        'One or more snag items do not belong to this project',
      );
    }
    return items;
  }

  private async requireList(projectId: number, listId: number) {
    const snagList = await this.snagListRepo.findOne({
      where: { id: listId, projectId },
    });
    if (!snagList) throw new NotFoundException('Snag list not found');
    return snagList;
  }

  private async requireRound(snagListId: number, roundNumber: number) {
    const round = await this.snagRoundRepo.findOne({
      where: { snagListId, roundNumber },
    });
    if (!round) throw new NotFoundException('Snag round not found');
    return round;
  }

  private async requireRoundById(projectId: number, roundId: number) {
    const round = await this.snagRoundRepo.findOne({
      where: { id: roundId },
      relations: ['snagList'],
    });
    if (!round || round.snagList?.projectId !== projectId) {
      throw new NotFoundException('Snag round not found');
    }
    return round;
  }

  private async requireItem(projectId: number, itemId: number) {
    const item = await this.snagItemRepo.findOne({
      where: { id: itemId },
      relations: ['snagList'],
    });
    if (!item || item.snagList?.projectId !== projectId) {
      throw new NotFoundException('Snag item not found');
    }
    return item;
  }

  private async canUserActOnStep(
    projectId: number,
    userId: number,
    step: SnagReleaseApprovalStep,
  ) {
    if (await this.isAdminUser(userId)) return true;
    if (step.assignedUserId && step.assignedUserId === userId) return true;
    if ((step.assignedUserIds || []).includes(userId)) return true;

    if (step.assignedRoleId) {
      const actors = await this.releaseStrategyService.getEligibleActors(
        projectId,
      );
      return actors.some(
        (actor: any) =>
          actor.userId === userId &&
          (actor.roleId === step.assignedRoleId ||
            (actor.projectRoleIds || []).includes(step.assignedRoleId) ||
            (actor.projectRoles || []).some(
              (role: any) => role.id === step.assignedRoleId,
            )),
      );
    }

    return false;
  }

  private async openNextRoundWithCarryForwardUsingRepos(
    snagList: SnagList,
    nextRoundNumber: number,
    repos: SnagCarryForwardRepos,
  ) {
    let nextRound = await repos.snagRoundRepo.findOne({
      where: { snagListId: snagList.id, roundNumber: nextRoundNumber },
    });

    if (!nextRound) {
      nextRound = await repos.snagRoundRepo.save(
        repos.snagRoundRepo.create({
          snagListId: snagList.id,
          roundNumber: nextRoundNumber,
          snagPhaseStatus: SnagRoundSnagPhaseStatus.OPEN,
          desnagPhaseStatus: SnagRoundDesnagPhaseStatus.LOCKED,
          currentVerifierLevel: 1,
          levelStatus: SnagRoundLevelStatus.READY_PENDING,
        }),
      );
    }

    const previousRoundItems = await repos.snagItemRepo.find({
      where: { snagListId: snagList.id, status: SnagItemStatus.ON_HOLD },
    });
    const sourceItems = previousRoundItems.filter(
      (item) => item.snagRoundId !== nextRound!.id,
    );

    let checklistChanged = false;
    const checklist = this.normalizeChecklistItems(snagList.commonChecklist);

    for (const item of sourceItems) {
      const clone = await repos.snagItemRepo.save(
        repos.snagItemRepo.create({
          snagListId: snagList.id,
          snagRoundId: nextRound.id,
          qualityRoomId: item.qualityRoomId,
          roomLabel: item.roomLabel,
          defectTitle: item.defectTitle,
          defectDescription: item.defectDescription,
          trade: item.trade,
          priority: item.priority,
          status: SnagItemStatus.OPEN,
          holdReason: null,
        }),
      );

      const photos = await repos.snagPhotoRepo.find({
        where: { snagItemId: item.id },
      });
      const beforePhotos = photos
        .filter((photo) => photo.type === SnagPhotoType.BEFORE)
        .map((photo) =>
          repos.snagPhotoRepo.create({
            snagItemId: clone.id,
            type: SnagPhotoType.BEFORE,
            fileUrl: photo.fileUrl,
          }),
        );
      if (beforePhotos.length) {
        await repos.snagPhotoRepo.save(beforePhotos);
      }

      for (const checklistItem of checklist) {
        if (checklistItem.linkedSnagItemId === item.id) {
          checklistItem.linkedSnagItemId = clone.id;
          checklistItem.status = 'IDENTIFIED';
          checklistChanged = true;
        }
      }
    }

    if (checklistChanged) {
      snagList.commonChecklist = checklist;
    }
  }

  private clearChecklistLinksForDeletedItems(
    snagList: SnagList,
    deletedItemIds: Set<number>,
    userId: number | null,
  ) {
    if (!deletedItemIds.size) {
      return;
    }

    const now = new Date().toISOString();
    snagList.commonChecklist = this.normalizeChecklistItems(
      snagList.commonChecklist,
    ).map((item) => {
      if (
        item.linkedSnagItemId == null ||
        !deletedItemIds.has(item.linkedSnagItemId)
      ) {
        return item;
      }

      return {
        ...item,
        linkedSnagItemId: null,
        status: 'IDENTIFIED',
        updatedAt: now,
        updatedById: userId,
      };
    });
  }

  private userHasExactPermission(
    user:
      | {
          roles?: string[];
          permissions?: string[];
        }
      | null
      | undefined,
    permission: string,
  ) {
    if (!user) return false;
    if (user.roles?.includes('Admin')) return true;
    return (user.permissions || []).includes(permission);
  }

  private triggerMilestoneRefresh(projectId: number) {
    if (!projectId) {
      return;
    }

    void this.milestoneService.handleProgressRefresh(projectId);
  }

  private countBy<T>(items: T[], getKey: (item: T) => string | null | undefined) {
    return items.reduce((map, item) => {
      const key = getKey(item)?.trim() || 'Unassigned';
      map.set(key, (map.get(key) || 0) + 1);
      return map;
    }, new Map<string, number>());
  }

  private mapToRows(map: Map<string, number>) {
    return [...map.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }
}
