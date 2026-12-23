import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash } from 'crypto';
import {
  InspectionWorkflowRun,
  WorkflowRunStatus,
} from './entities/inspection-workflow-run.entity';
import {
  InspectionWorkflowStep,
  WorkflowStepStatus,
} from './entities/inspection-workflow-step.entity';
import {
  UserProjectAssignment,
  AssignmentStatus,
} from '../projects/entities/user-project-assignment.entity';
import { QualitySignature } from './entities/quality-signature.entity';
import {
  QualityInspection,
  InspectionStatus,
} from './entities/quality-inspection.entity';
import { AuditService } from '../audit/audit.service';
import { PushNotificationService } from '../notifications/push-notification.service';
import { NotificationComposerService } from '../notifications/notification-composer.service';
import { ReleaseStrategyService } from '../planning/release-strategy.service';
import {
  QualityInspectionStage,
  StageStatus,
} from './entities/quality-inspection-stage.entity';
import { ReleaseStrategy, ReleaseStrategyStatus, RestartPolicy } from '../planning/entities/release-strategy.entity';
import { ApprovalRuntimeService, ProjectApprovalActor } from '../common/approval-runtime.service';
import { canRepairRoleStep, isOpenRfiRun, planRfiVendorRoleRepair } from './rfi-vendor-role-repair';
import { AuditLog } from '../audit/audit-log.entity';
import { QualityPourCardService } from './quality-pour-card.service';
import { QualityInspectionAttachmentService } from './quality-inspection-attachment.service';

@Injectable()
export class InspectionWorkflowService {
  constructor(
    @InjectRepository(InspectionWorkflowRun)
    private readonly runRepo: Repository<InspectionWorkflowRun>,
    @InjectRepository(InspectionWorkflowStep)
    private readonly stepRepo: Repository<InspectionWorkflowStep>,
    @InjectRepository(UserProjectAssignment)
    private readonly assignmentRepo: Repository<UserProjectAssignment>,
    @InjectRepository(QualitySignature)
    private readonly signatureRepo: Repository<QualitySignature>,
    @InjectRepository(QualityInspection)
    private readonly inspectionRepo: Repository<QualityInspection>,
    @InjectRepository(QualityInspectionStage)
    private readonly stageRepo: Repository<QualityInspectionStage>,
    private readonly releaseStrategyService: ReleaseStrategyService,
    private readonly auditService: AuditService,
    private readonly pushService: PushNotificationService,
    private readonly notificationComposer: NotificationComposerService,
    private readonly approvalRuntimeService: ApprovalRuntimeService,
    private readonly qualityPourCardService: QualityPourCardService,
    private readonly attachmentService: QualityInspectionAttachmentService,
  ) {}

  private generateSignatureHash(
    signatureData: string,
    userId: number,
    timestamp: Date,
  ): string {
    const payload = `${signatureData}|${userId}|${timestamp.toISOString()}`;
    return createHash('sha256').update(payload).digest('hex');
  }

  private async getInspectionOrThrow(inspectionId: number) {
    const inspection = await this.inspectionRepo.findOne({
      where: { id: inspectionId },
      relations: ['stages', 'stages.stageTemplate', 'activity'],
    });
    if (!inspection) {
      throw new NotFoundException('Inspection not found');
    }
    return inspection;
  }

  private async getActorMap(projectId: number): Promise<Map<number, ProjectApprovalActor>> {
    return this.approvalRuntimeService.getProjectActorMap(projectId);
  }

  private buildApprovalContext(inspection: QualityInspection) {
    return {
      projectId: inspection.projectId,
      moduleCode: 'QUALITY',
      processCode: inspection.processCode || 'QA_QC_APPROVAL',
      documentType: inspection.documentType || null,
      documentId: inspection.id,
      initiatorUserId: inspection.requestedById ?? null,
      epsNodeId: inspection.epsNodeId ?? null,
      vendorId: inspection.vendorId ?? null,
      extraAttributes: {
        activityId: inspection.activityId,
        listId: inspection.listId,
        partNo: inspection.partNo,
        totalParts: inspection.totalParts,
      },
    };
  }

  private async loadRoleRepairContext(projectId: number, directorySnapshot?: () => ReturnType<ReleaseStrategyService['getApprovalDirectory']>) {
    const [strategies, directory] = await Promise.all([
      this.releaseStrategyService.listStrategies(projectId, { status: ReleaseStrategyStatus.ACTIVE, moduleCode: 'QUALITY' }),
      directorySnapshot ? directorySnapshot() : this.releaseStrategyService.getApprovalDirectory(projectId),
    ]);
    return { strategies, directory };
  }

  async repairLegacyVendorAssignments(
    inspection: QualityInspection,
    run: InspectionWorkflowRun,
    triggeredBy?: number,
    cache = new Map<number, ReturnType<InspectionWorkflowService['loadRoleRepairContext']>>(),
    directorySnapshot?: () => ReturnType<ReleaseStrategyService['getApprovalDirectory']>,
  ): Promise<InspectionWorkflowRun> {
    if (!isOpenRfiRun(run, inspection) || !run.steps?.some(canRepairRoleStep)) return run;
    if (!cache.has(inspection.projectId)) cache.set(inspection.projectId, this.loadRoleRepairContext(inspection.projectId, directorySnapshot));
    const { strategies, directory } = await cache.get(inspection.projectId)!;
    const strategy = strategies.find(s => s.id === run.releaseStrategyId);
    const context = { ...this.buildApprovalContext(inspection), processCode: run.processCode || inspection.processCode || 'QA_QC_APPROVAL' };
    if (!strategy || !this.releaseStrategyService.matchesStrategy(strategy, context)) return run;
    const proposed = planRfiVendorRoleRepair(run, inspection, strategy, directory.roles, directory.actors);
    if (!proposed.length) return run;
    const auditUserId = triggeredBy || strategy.createdBy || inspection.requestedById;
    if (!auditUserId) return run;

    await this.runRepo.manager.transaction(async manager => {
      const currentInspection = await manager.findOne(QualityInspection, { where: { id: inspection.id }, lock: { mode: 'pessimistic_write' } });
      const currentRun = await manager.findOne(InspectionWorkflowRun, { where: { id: run.id }, lock: { mode: 'pessimistic_write' } });
      if (!currentInspection || !currentRun || currentInspection.projectId !== inspection.projectId || !isOpenRfiRun(currentRun, currentInspection)) return [];
      const currentStrategy = await manager.findOne(ReleaseStrategy, { where: { id: strategy.id, projectId: inspection.projectId }, relations: ['steps', 'conditions'] });
      if (!currentStrategy || currentStrategy.version !== strategy.version || !this.releaseStrategyService.matchesStrategy(currentStrategy, { ...this.buildApprovalContext(currentInspection), processCode: currentRun.processCode || currentInspection.processCode || 'QA_QC_APPROVAL' })) return [];
      currentRun.steps = await manager.find(InspectionWorkflowStep, { where: { runId: run.id } });
      const repairs = planRfiVendorRoleRepair(currentRun, currentInspection, currentStrategy, directory.roles, directory.actors);
      if (!repairs.length) return [];
      const signatures = await manager.find(QualitySignature, { where: { inspectionId: inspection.id }, select: { workflowStepId: true, approvalLevelOrder: true, actionType: true, isReversed: true } });
      const applied: typeof repairs = [];
      for (const repair of repairs) {
        // Never rewrite a level that already has recorded approval evidence.
        if (signatures.some(s => ['STAGE_APPROVE', 'FINAL_APPROVE'].includes(s.actionType) && (s.workflowStepId === repair.stepId || s.approvalLevelOrder === repair.stepOrder || (s.actionType === 'STAGE_APPROVE' && s.approvalLevelOrder == null)))) continue;
        const result = await manager.update(InspectionWorkflowStep, { id: repair.stepId, assignedRoleId: repair.oldRoleId }, { assignedRoleId: repair.newRoleId });
        if (result.affected === 1) applied.push(repair);
      }
      if (applied.length) await manager.save(AuditLog, {
        userId: auditUserId, projectId: inspection.projectId, module: 'QUALITY', action: 'REPAIR_LEGACY_VENDOR_APPROVAL_ROLE', recordId: String(inspection.id),
        details: { automated: true, runId: run.id, originalStrategyVersion: currentRun.releaseStrategyVersion, correctedFromStrategyVersion: currentStrategy.version, changes: applied },
      });
      return applied;
    });
    // A concurrent request may already have repaired the same row. Return the fresh snapshot.
    const freshSteps = await this.stepRepo.find({ where: { runId: run.id }, order: { stepOrder: 'ASC' } });
    for (const step of run.steps) {
      const fresh = freshSteps.find(s => s.id === step.id);
      if (fresh) step.assignedRoleId = fresh.assignedRoleId;
    }
    return run;
  }

  private async notifyStep(
    inspection: QualityInspection,
    step: InspectionWorkflowStep | undefined | null,
    levelLabel?: string | null,
    stageName?: string | null,
  ) {
    if (!step) return;
    const notification =
      await this.notificationComposer.composeInspectionApprovalRequired({
        projectId: inspection.projectId,
        epsNodeId: inspection.epsNodeId,
        activityLabel: inspection.activity?.activityName || null,
        subjectLabel: `RFI #${inspection.id}`,
        inspectionId: inspection.id,
        levelLabel: levelLabel || null,
        stageName: stageName || null,
      });
    if (step.assignedRoleId) {
      this.pushService
        .sendToProjectRole(
          inspection.projectId,
          step.assignedRoleId,
          notification.title,
          notification.body,
          {
            inspectionId: String(inspection.id),
            ...notification.data,
          },
        )
        .catch(() => {
          /* non-fatal */
        })
      return;
    }

    const assignedUserIds = step.assignedUserIds?.length
      ? step.assignedUserIds
      : step.assignedUserId
        ? [step.assignedUserId]
        : [];

    if (assignedUserIds.length > 0) {
      this.pushService
        .sendToProjectUsers(
          inspection.projectId,
          assignedUserIds,
          notification.title,
          notification.body,
          {
            inspectionId: String(inspection.id),
            ...notification.data,
          },
        )
        .catch(() => {
          /* non-fatal */
        });
    }
  }

  private async getRestartPolicy(
    inspection: QualityInspection,
    run: InspectionWorkflowRun,
  ): Promise<RestartPolicy> {
    if (!run.releaseStrategyId) {
      return RestartPolicy.RESTART_FROM_LEVEL_1;
    }

    try {
      const strategy = await this.releaseStrategyService.getStrategy(
        inspection.projectId,
        run.releaseStrategyId,
      );
      return strategy.restartPolicy || RestartPolicy.RESTART_FROM_LEVEL_1;
    } catch {
      return RestartPolicy.RESTART_FROM_LEVEL_1;
    }
  }

  private async assertUserCanApproveStep(
    inspection: QualityInspection,
    step: InspectionWorkflowStep,
    userId: number,
    isAdmin: boolean,
  ) {
    if (isAdmin) return;

    const actor = await this.approvalRuntimeService.getProjectActor(inspection.projectId, userId);
    if (!actor || (actor.sourceType === 'TEMP_VENDOR' && !actor.vendorPermissions?.includes('QUALITY.INSPECTION.STAGE_APPROVE'))) {
      throw new ForbiddenException('You do not have RFI approval permission in this project');
    }

    const assignedUserIds = step.assignedUserIds?.length
      ? step.assignedUserIds
      : step.assignedUserId
        ? [step.assignedUserId]
        : [];

    if (assignedUserIds.includes(userId)) {
      return;
    }

    if (step.assignedRoleId) {
      const projectRoleIds = actor?.projectRoleIds || [];
      if (projectRoleIds.includes(step.assignedRoleId)) {
        return;
      }
    }

    throw new ForbiddenException(
      'You are not allowed to approve this workflow step',
    );
  }

  private async getHighestEligibleStepAtOrAboveCurrent(
    inspection: QualityInspection,
    run: InspectionWorkflowRun,
    userId: number,
    isAdmin: boolean,
  ) {
    const sortedSteps = [...(run.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
    const currentOrder = run.currentStepOrder || sortedSteps[0]?.stepOrder || 1;
    const candidates = sortedSteps.filter((step) => step.stepOrder >= currentOrder);
    const eligible: InspectionWorkflowStep[] = [];

    for (const step of candidates) {
      try {
        await this.assertUserCanApproveStep(inspection, step, userId, isAdmin);
        eligible.push(step);
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }
    }

    return eligible.length > 0 ? eligible[eligible.length - 1] : null;
  }

  async assertUserCanApproveInspectionStep(
    inspectionId: number,
    userId: number,
    isAdmin: boolean,
    stepOrder?: number,
  ) {
    const run = await this.getOrStartWorkflowState(inspectionId, userId);

    if (!run) {
      throw new NotFoundException('Workflow is not configured for this inspection');
    }

    const targetOrder = stepOrder ?? run.currentStepOrder;
    let targetStep = run.steps.find((step) => step.stepOrder === targetOrder);

    if (!stepOrder) {
      const highestEligibleStep = await this.getHighestEligibleStepAtOrAboveCurrent(
        run.inspection,
        run,
        userId,
        isAdmin,
      );
      if (highestEligibleStep) {
        targetStep = highestEligibleStep;
      }
    }

    if (!targetStep) {
      throw new NotFoundException('Workflow step not found');
    }

    await this.assertUserCanApproveStep(run.inspection, targetStep, userId, isAdmin);
    return targetStep;
  }

  async getOrStartWorkflowState(
    inspectionId: number,
    userId?: number,
  ): Promise<InspectionWorkflowRun | null> {
    let run = await this.runRepo.findOne({
      where: { inspectionId },
      relations: ['inspection', 'steps', 'steps.signature'],
      order: { steps: { stepOrder: 'ASC' } },
    });

    if (!run) {
      const inspection = await this.getInspectionOrThrow(inspectionId);
      await this.startWorkflowForInspection(
        inspectionId,
        inspection.listId,
        inspection.projectId,
        inspection.requestedById || userId || 1,
      );
      run = await this.runRepo.findOne({
        where: { inspectionId },
        relations: ['inspection', 'steps', 'steps.signature'],
        order: { steps: { stepOrder: 'ASC' } },
      });
    }

    if (run) return this.repairLegacyVendorAssignments(run.inspection || await this.getInspectionOrThrow(inspectionId), run, userId);
    return run;
  }

  async getEligibleApprovalStepsForUser(
    inspectionId: number,
    userId: number,
    isAdmin: boolean,
    existingRun?: InspectionWorkflowRun,
  ): Promise<InspectionWorkflowStep[]> {
    const run = existingRun || await this.getOrStartWorkflowState(inspectionId, userId);
    if (!run) {
      throw new NotFoundException('Workflow is not configured for this inspection');
    }

    const inspection = run.inspection || (await this.getInspectionOrThrow(inspectionId));
    if (isAdmin) {
      return [...(run.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
    }

    const actor = await this.approvalRuntimeService.getProjectActor(inspection.projectId, userId);
    if (!actor || (actor.sourceType === 'TEMP_VENDOR' && !actor.vendorPermissions?.includes('QUALITY.INSPECTION.STAGE_APPROVE'))) return [];
    return (run.steps || []).filter(step => {
      const users = step.assignedUserIds?.length ? step.assignedUserIds : step.assignedUserId ? [step.assignedUserId] : [];
      return users.includes(userId) || (!!step.assignedRoleId && actor.projectRoleIds.includes(step.assignedRoleId));
    }).sort((a, b) => a.stepOrder - b.stepOrder);
  }

  async startWorkflowForInspection(
    inspectionId: number,
    listId: number,
    projectId: number,
    raiserUserId: number,
  ): Promise<InspectionWorkflowRun | null> {
    const inspection = await this.getInspectionOrThrow(inspectionId);
    const processCandidates: string[] = Array.from(
      new Set(
        [
          'QA_QC_APPROVAL',
          inspection.processCode,
          'INSPECTION_APPROVAL',
          'RFI_APPROVAL',
        ].filter((value): value is string => Boolean(value)),
      ),
    );

    let resolved: Awaited<
      ReturnType<typeof this.releaseStrategyService.resolveStrategy>
    > | null = null;
    let matchedProcessCode: string | null = null;

    for (const processCode of processCandidates) {
      const context = {
        ...this.buildApprovalContext(inspection),
        processCode,
      };
      const candidate = await this.releaseStrategyService.resolveStrategy(
        projectId,
        context,
      );
      if (candidate?.matchedStrategy?.resolvedSteps?.length) {
        resolved = candidate;
        matchedProcessCode = processCode;
        break;
      }
    }

    if (!resolved?.matchedStrategy?.resolvedSteps?.length) {
      return null;
    }

    if (matchedProcessCode && inspection.processCode !== matchedProcessCode) {
      inspection.processCode = matchedProcessCode;
      await this.inspectionRepo.save(inspection);
    }

    const actorMap = await this.getActorMap(projectId);
    const stepsPayload = [...resolved.matchedStrategy.resolvedSteps].sort(
      (a, b) => a.levelNo - b.levelNo,
    );
    const firstStep = stepsPayload[0];
    const raiserActor = actorMap.get(raiserUserId);
    const now = new Date();

    const run = await this.runRepo.save(
      this.runRepo.create({
        inspectionId,
        workflowTemplateId: null,
        releaseStrategyId: resolved.matchedStrategy.id,
        releaseStrategyVersion: resolved.matchedStrategy.version ?? null,
        strategyName: resolved.matchedStrategy.name,
        moduleCode: resolved.matchedStrategy.moduleCode,
        processCode: resolved.matchedStrategy.processCode,
        documentType: resolved.matchedStrategy.documentType || null,
        currentStepOrder: firstStep.levelNo,
        status: WorkflowRunStatus.IN_PROGRESS,
      }),
    );

    const stepEntities = stepsPayload.map((step, index) => {
      const primaryActor = step.approvers?.[0] || null;
      const isFirst = index === 0;
      return this.stepRepo.create({
        runId: run.id,
        workflowNodeId: null,
        stepOrder: step.levelNo,
        assignedUserId:
          step.approverMode === 'USER'
            ? step.userIds?.[0] || step.userId || null
            : null,
        assignedUserIds:
          step.approverMode === 'USER'
            ? step.userIds?.length
              ? step.userIds
              : step.userId
                ? [step.userId]
                : []
            : null,
        assignedRoleId: step.roleId || null,
        stepName: step.stepName,
        approverMode: step.approverMode,
        canDelegate: Boolean(step.canDelegate),
        minApprovalsRequired: step.minApprovalsRequired ?? 1,
        currentApprovalCount: 0,
        approvedUserIds: [],
        status: isFirst ? WorkflowStepStatus.PENDING : WorkflowStepStatus.WAITING,
        signerDisplayName: null,
        signerCompany: null,
        signerRole: null,
      });
    });

    await this.stepRepo.save(stepEntities);

    if (raiserActor) {
      await this.auditService.log(
        raiserUserId,
        'QUALITY',
        'START_RELEASE_STRATEGY_WORKFLOW',
        String(inspectionId),
        inspection.epsNodeId,
        {
          listId,
          strategyId: run.releaseStrategyId,
          strategyVersion: run.releaseStrategyVersion,
          strategyName: run.strategyName,
          raiser: raiserActor.displayName,
        },
      );
    }

    await this.notifyStep(inspection, stepEntities[0], 'Level 1');

    return this.getWorkflowState(inspectionId);
  }

  async getWorkflowState(
    inspectionId: number,
  ): Promise<InspectionWorkflowRun | null> {
    const run = await this.runRepo.findOne({
      where: { inspectionId },
      relations: ['inspection', 'steps', 'steps.signature', 'workflowTemplate'],
      order: {
        steps: {
          stepOrder: 'ASC',
        },
      },
    });
    return run ? this.repairLegacyVendorAssignments(run.inspection, run) : null;
  }

  async getEligibleApprovers(projectId: number) {
    return this.approvalRuntimeService.getEligibleApproverOptions(projectId);
  }

  async advanceWorkflow(
    inspectionId: number,
    userId: number,
    signatureId: number,
    signedByName: string,
    comments?: string,
    signatureData?: string,
    isAdmin: boolean = false,
  ): Promise<{ run: InspectionWorkflowRun; isFinal: boolean }> {
    const run = await this.getWorkflowState(inspectionId);
    if (!run) {
      throw new NotFoundException('Workflow run not found');
    }
    if (run.status !== WorkflowRunStatus.IN_PROGRESS) {
      throw new BadRequestException('Workflow is not in progress');
    }

    const inspection = await this.getInspectionOrThrow(inspectionId);
    if (inspection.isLocked && !isAdmin) {
      throw new ForbiddenException(
        'This inspection is locked after approval. Only admin can modify it.',
      );
    }

    const sortedSteps = [...(run.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
    const currentStep = sortedSteps.find(
      (step) => step.stepOrder === run.currentStepOrder,
    );
    if (!currentStep) {
      throw new NotFoundException('Current workflow step not found');
    }

    const effectiveStep =
      (await this.getHighestEligibleStepAtOrAboveCurrent(
        inspection,
        run,
        userId,
        isAdmin,
      )) || currentStep;

    if (
      effectiveStep.status !== WorkflowStepStatus.PENDING &&
      effectiveStep.status !== WorkflowStepStatus.IN_PROGRESS &&
      effectiveStep.status !== WorkflowStepStatus.WAITING
    ) {
      throw new BadRequestException('This workflow step is not open for approval');
    }

    await this.assertUserCanApproveStep(inspection, effectiveStep, userId, isAdmin);

    let effectiveSignatureId = signatureId;
    const now = new Date();
    const actorMap = await this.getActorMap(inspection.projectId);
    const actor = actorMap.get(userId);

    if (!effectiveSignatureId && !signatureData) {
      throw new BadRequestException(
        'A digital signature is required to approve this workflow step.',
      );
    }

    const existingApprovals = await this.signatureRepo.count({
      where: {
        workflowStepId: effectiveStep.id,
        signedByUserId: userId,
        isReversed: false,
      } as any,
    });
    if (existingApprovals > 0) {
      throw new BadRequestException(
        'You have already approved this workflow level.',
      );
    }

    if (!effectiveSignatureId && signatureData) {
      const signatureHash = this.generateSignatureHash(signatureData, userId, now);
      const sig = this.signatureRepo.create({
        inspectionId,
        workflowStepId: effectiveStep.id,
        userId,
        signedByUserId: userId,
        actionType: 'FINAL_APPROVE',
        role: actor?.primaryRoleLabel || effectiveStep.stepName || 'Approver',
        signedBy: signedByName,
        signerDisplayName: actor?.displayName || signedByName,
        signerCompany: actor?.companyLabel || 'Internal Team',
        signerRoleLabel:
          actor?.primaryRoleLabel || actor?.projectRoleNames?.[0] || effectiveStep.stepName,
        sourceType: actor?.sourceType || 'PERMANENT',
        signatureData,
        lockHash: signatureHash,
        metadata: {
          timestamp: now,
        },
      });
      const savedSig = await this.signatureRepo.save(sig);
      effectiveSignatureId = savedSig.id;
    }

    const inheritedSteps = sortedSteps.filter(
      (step) =>
        step.stepOrder >= currentStep.stepOrder &&
        step.stepOrder < effectiveStep.stepOrder &&
        step.status !== WorkflowStepStatus.COMPLETED,
    );

    if (inheritedSteps.length > 0) {
      const inheritedSignatureData =
        signatureData ||
        `auto-inherited-workflow-approval:${inspectionId}:${effectiveStep.stepOrder}:${userId}:${now.toISOString()}`;
      const inheritedSignatureHash = this.generateSignatureHash(
        inheritedSignatureData,
        userId,
        now,
      );
      const inheritedSignatures = await this.signatureRepo.save(
        inheritedSteps.map((step) =>
          this.signatureRepo.create({
            inspectionId,
            workflowStepId: step.id,
            approvalLevelOrder: step.stepOrder,
            approvalLevelName: step.stepName || `Level ${step.stepOrder}`,
            approvalAssignedUserId: step.assignedUserId ?? null,
            approvalAssignedRoleId: step.assignedRoleId ?? null,
            isAutoInherited: true,
            inheritedFromStepOrder: effectiveStep.stepOrder,
            userId,
            signedByUserId: userId,
            actionType: 'FINAL_APPROVE',
            role: actor?.primaryRoleLabel || effectiveStep.stepName || 'Approver',
            signedBy: signedByName,
            signerDisplayName: actor?.displayName || signedByName,
            signerCompany: actor?.companyLabel || 'Internal Team',
            signerRoleLabel:
              actor?.primaryRoleLabel || actor?.projectRoleNames?.[0] || effectiveStep.stepName,
            sourceType: actor?.sourceType || 'PERMANENT',
            signatureData: inheritedSignatureData,
            lockHash: inheritedSignatureHash,
            metadata: { timestamp: now, autoInherited: true } as any,
          }),
        ),
      );

      inheritedSteps.forEach((step, index) => {
        const inheritedSignature = inheritedSignatures[index];
        step.status = WorkflowStepStatus.COMPLETED;
        step.signatureId = inheritedSignature?.id || null;
        step.signedBy = signedByName;
        step.signerDisplayName = actor?.displayName || signedByName;
        step.signerCompany = actor?.companyLabel || 'Internal Team';
        step.signerRole =
          actor?.primaryRoleLabel || actor?.projectRoleNames?.[0] || step.stepName;
        step.approvedUserIds = Array.from(
          new Set([...(step.approvedUserIds || []), userId]),
        );
        step.currentApprovalCount = Math.max(1, step.minApprovalsRequired || 1);
        step.comments =
          comments ||
          `Auto-approved by higher level ${effectiveStep.stepOrder}`;
        step.completedAt = now;
      });
      await this.stepRepo.save(inheritedSteps);
    }

    effectiveStep.status = WorkflowStepStatus.COMPLETED;
    effectiveStep.signatureId =
      effectiveSignatureId && effectiveSignatureId > 0 ? effectiveSignatureId : null;
    effectiveStep.signedBy = signedByName;
    effectiveStep.signerDisplayName = actor?.displayName || signedByName;
    effectiveStep.signerCompany = actor?.companyLabel || 'Internal Team';
    effectiveStep.signerRole =
      actor?.primaryRoleLabel || actor?.projectRoleNames?.[0] || effectiveStep.stepName;
    const approvedUserIds = Array.from(
      new Set([...(effectiveStep.approvedUserIds || []), userId]),
    );
    effectiveStep.approvedUserIds = approvedUserIds;
    effectiveStep.currentApprovalCount = approvedUserIds.length;
    effectiveStep.comments = comments || effectiveStep.comments || '';

    const requiredApprovals = Math.max(1, effectiveStep.minApprovalsRequired || 1);
    const stepSatisfied = effectiveStep.currentApprovalCount >= requiredApprovals;

    if (!stepSatisfied) {
      effectiveStep.status = WorkflowStepStatus.IN_PROGRESS;
      effectiveStep.completedAt = null;
      run.currentStepOrder = effectiveStep.stepOrder;
      await this.stepRepo.save(effectiveStep);
      const savedRun = await this.runRepo.save(run);
      return { run: savedRun, isFinal: false };
    }

    effectiveStep.status = WorkflowStepStatus.COMPLETED;
    effectiveStep.completedAt = now;
    await this.stepRepo.save(effectiveStep);

    const nextStep = sortedSteps.find(
      (step) => step.stepOrder === effectiveStep.stepOrder + 1,
    );
    let isFinal = false;

    if (nextStep) {
      nextStep.status = WorkflowStepStatus.PENDING;
      await this.stepRepo.save(nextStep);
      run.currentStepOrder = nextStep.stepOrder;

      if (
        inspection.status === InspectionStatus.PENDING ||
        inspection.status === InspectionStatus.PARTIALLY_APPROVED
      ) {
        inspection.status = InspectionStatus.PARTIALLY_APPROVED;
        await this.inspectionRepo.save(inspection);
      }

      await this.notifyStep(
        inspection,
        nextStep,
        `Level ${nextStep.stepOrder}`,
      );
    } else {
      const refreshedInspection = await this.getInspectionOrThrow(inspectionId);
      await this.qualityPourCardService.assertRequiredCardsSubmitted(
        inspectionId,
      );
      const pendingStages = refreshedInspection.stages.filter(
        (stage) => stage.status !== StageStatus.APPROVED,
      );
      if (pendingStages.length > 0) {
        const pendingNames = pendingStages
          .map((stage) => stage.stageTemplate?.name || `Stage #${stage.id}`)
          .join(', ');
        throw new BadRequestException(
          `Cannot give final approval. The following stages are not yet approved: ${pendingNames}`,
        );
      }

      run.status = WorkflowRunStatus.COMPLETED;
      isFinal = true;
      refreshedInspection.status = InspectionStatus.APPROVED;
      refreshedInspection.inspectionDate = now.toISOString().split('T')[0];
      refreshedInspection.inspectedBy = actor?.displayName || signedByName;
      refreshedInspection.isLocked = true;
      refreshedInspection.lockedAt = now;
      refreshedInspection.lockedByUserId = userId;
      await this.inspectionRepo.save(refreshedInspection);
      await this.qualityPourCardService.lockSubmittedCards(inspectionId);
      await this.attachmentService.lockForInspection(inspectionId);

      if (refreshedInspection.requestedById) {
        const notification =
          await this.notificationComposer.composeInspectionDecision({
            projectId: refreshedInspection.projectId,
            epsNodeId: refreshedInspection.epsNodeId,
            activityLabel: refreshedInspection.activity?.activityName || null,
            subjectLabel: `RFI #${inspectionId}`,
            inspectionId,
            decisionLabel: 'RFI Fully Approved',
          });
        this.pushService
          .sendToProjectUsers(
            refreshedInspection.projectId,
            [refreshedInspection.requestedById],
            notification.title,
            notification.body,
            { inspectionId: String(inspectionId), ...notification.data },
          )
          .catch(() => {
            /* non-fatal */
          });
      }
    }

    const savedRun = await this.runRepo.save(run);
    return { run: savedRun, isFinal };
  }

  async rejectWorkflow(
    inspectionId: number,
    userId: number,
    comments: string,
    isAdmin: boolean = false,
  ): Promise<InspectionWorkflowRun> {
    const run = await this.getWorkflowState(inspectionId);
    if (!run) throw new NotFoundException('Workflow run not found');

    const inspection = await this.getInspectionOrThrow(inspectionId);
    if (
      run.status === WorkflowRunStatus.COMPLETED ||
      inspection.status === InspectionStatus.APPROVED ||
      inspection.isLocked
    ) {
      throw new BadRequestException(
        'Final approved checklist cannot be rejected. Only admin can reverse or delete it.',
      );
    }
    if (run.status !== WorkflowRunStatus.IN_PROGRESS) {
      throw new BadRequestException('Workflow is not in progress');
    }

    const currentStep = run.steps.find(
      (step) => step.stepOrder === run.currentStepOrder,
    );
    if (!currentStep) {
      throw new NotFoundException('Current workflow step not found');
    }

    await this.assertUserCanApproveStep(inspection, currentStep, userId, isAdmin);

    const sortedSteps = [...run.steps].sort((a, b) => a.stepOrder - b.stepOrder);
    const firstStep = sortedSteps[0];
    if (!firstStep) {
      throw new NotFoundException('Workflow approval levels are not configured');
    }
    const restartPolicy = await this.getRestartPolicy(inspection, run);
    const approvalStepIdsToReverse = sortedSteps
      .filter((step) => step.stepOrder <= currentStep.stepOrder)
      .map((step) => step.id);

    await this.signatureRepo
      .createQueryBuilder()
      .update(QualitySignature)
      .set({
        isReversed: true,
        reversedAt: new Date(),
        reversedByUserId: userId,
        reversalReason: comments || 'Rejected',
      })
      .where('"inspectionId" = :inspectionId', { inspectionId })
      .andWhere('"isReversed" = false')
      .andWhere('"actionType" = :actionType', { actionType: 'FINAL_APPROVE' })
      .andWhere(
        approvalStepIdsToReverse.length > 0
          ? '("workflowStepId" IN (:...approvalStepIdsToReverse) OR ("approvalLevelOrder" IS NOT NULL AND "approvalLevelOrder" <= :currentStepOrder))'
          : '("approvalLevelOrder" IS NOT NULL AND "approvalLevelOrder" <= :currentStepOrder)',
        {
          approvalStepIdsToReverse,
          currentStepOrder: currentStep.stepOrder,
        },
      )
      .execute();

    for (const step of sortedSteps) {
      step.status =
        step.id === firstStep.id
          ? WorkflowStepStatus.PENDING
          : WorkflowStepStatus.WAITING;
      step.completedAt = null;
      step.signatureId = null;
      step.currentApprovalCount = 0;
      step.approvedUserIds = [];
      step.signedBy = null;
      step.signerDisplayName = null;
      step.signerCompany = null;
      step.signerRole = null;
      step.comments =
        step.id === firstStep.id
          ? `Restarted after rejection at level ${currentStep.stepOrder}: ${comments || 'Rejected'}`
          : null;
    }
    await this.stepRepo.save(sortedSteps);

    run.currentStepOrder = firstStep.stepOrder;
    run.status = WorkflowRunStatus.IN_PROGRESS;
    inspection.status = InspectionStatus.PENDING;
    inspection.isLocked = false;
    inspection.lockedAt = null;
    inspection.lockedByUserId = null;
    await this.inspectionRepo.save(inspection);
    await this.attachmentService.unlockForInspection(inspectionId);

    if (inspection.requestedById) {
      const notification =
        await this.notificationComposer.composeInspectionDecision({
          projectId: inspection.projectId,
          epsNodeId: inspection.epsNodeId,
          activityLabel: inspection.activity?.activityName || null,
          subjectLabel: `RFI #${inspectionId}`,
          inspectionId,
          decisionLabel: 'RFI Workflow Rejected',
          comments:
            comments +
            '. Workflow resumes from level 1 for re-approval.',
        });
      this.pushService
        .sendToProjectUsers(
          inspection.projectId,
          [inspection.requestedById],
          notification.title,
          notification.body,
          { inspectionId: String(inspectionId), ...notification.data },
        )
        .catch(() => {
          /* non-fatal */
        });
    }

    await this.auditService.log(
      userId,
      'QUALITY',
      'REJECT_RFI_WORKFLOW',
      String(inspectionId),
      inspection.epsNodeId,
      {
        comments,
        restartPolicy,
        restartFromStep: run.currentStepOrder,
        reversedApprovalLevelsThrough: currentStep.stepOrder,
      },
    );

    const savedRun = await this.runRepo.save(run);
    await this.notifyStep(inspection, firstStep, 'Level 1');
    return savedRun;
  }

  async reverseWorkflow(
    inspectionId: number,
    userId: number,
    reason: string,
    isAdmin: boolean = false,
  ): Promise<InspectionWorkflowRun> {
    if (!isAdmin) {
      throw new ForbiddenException('Only admin can reverse approved workflows');
    }

    const run = await this.getWorkflowState(inspectionId);
    if (!run) throw new NotFoundException('Workflow run not found');

    const inspection = await this.getInspectionOrThrow(inspectionId);
    const now = new Date();

    inspection.status = InspectionStatus.PENDING;
    inspection.isLocked = false;
    inspection.lockedAt = null;
    inspection.lockedByUserId = null;
    await this.inspectionRepo.save(inspection);

    const stagesToReopen = (inspection.stages || []).filter(
      (stage) => stage.status === StageStatus.APPROVED || stage.isLocked,
    );
    for (const stage of stagesToReopen) {
      stage.status = StageStatus.COMPLETED;
      stage.isLocked = false;
      stage.lockedAt = null;
      stage.lockedByUserId = null;
    }
    if (stagesToReopen.length > 0) {
      await this.stageRepo.save(stagesToReopen);
    }

    await this.qualityPourCardService.unlockForInspection(inspectionId);
    await this.attachmentService.unlockForInspection(inspectionId);

    const sortedSteps = [...run.steps].sort((a, b) => a.stepOrder - b.stepOrder);
    const firstStep = sortedSteps[0];
    for (const step of sortedSteps) {
      if (step.stepOrder === firstStep?.stepOrder) {
        step.status = WorkflowStepStatus.PENDING;
      } else {
        step.status = WorkflowStepStatus.WAITING;
      }
      step.completedAt = null;
      step.signatureId = null;
      step.currentApprovalCount = 0;
      step.approvedUserIds = [];
      step.signedBy = null;
      step.signerDisplayName = null;
      step.signerCompany = null;
      step.signerRole = null;
      step.comments =
        step.stepOrder === firstStep?.stepOrder
          ? `Reopened after admin reversal: ${reason}`
          : null;
      await this.stepRepo.save(step);
    }

    await this.signatureRepo.update(
      { inspectionId, isReversed: false },
      {
        isReversed: true,
        reversedAt: now,
        reversedByUserId: userId,
        reversalReason: reason,
      },
    );

    run.status = WorkflowRunStatus.IN_PROGRESS;
    run.currentStepOrder = firstStep?.stepOrder || 1;
    const savedRun = await this.runRepo.save(run);

    // Notify the original raiser that their approved RFI has been reversed
    if (inspection.requestedById) {
      const notification =
        await this.notificationComposer.composeInspectionDecision({
          projectId: inspection.projectId,
          epsNodeId: inspection.epsNodeId,
          activityLabel: inspection.activity?.activityName || null,
          subjectLabel: `RFI #${inspectionId}`,
          inspectionId,
          decisionLabel: 'RFI Approval Reversed and Reopened',
          comments: `${reason}. Workflow reopened from level 1 for re-approval.`,
        });
      this.pushService
        .sendToProjectUsers(
          inspection.projectId,
          [inspection.requestedById],
          notification.title,
          notification.body,
          { inspectionId: String(inspectionId), ...notification.data },
        )
        .catch(() => {
          /* non-fatal */
        });
    }

    await this.auditService.log(
      userId,
      'QUALITY',
      'REVERSE_RFI',
      String(inspectionId),
      inspection.epsNodeId,
      {
        reason,
        previousStatus: 'APPROVED',
        newStatus: InspectionStatus.PENDING,
        reopenedFromStep: run.currentStepOrder,
      },
    );

    if (firstStep) {
      await this.notifyStep(inspection, firstStep, 'Level 1');
    }

    return savedRun;
  }

  async delegateWorkflowStep(
    inspectionId: number,
    currentUserId: number,
    newUserId: number,
    comments?: string,
    isAdmin: boolean = false,
    stepOrder?: number,
  ): Promise<InspectionWorkflowRun> {
    const run = await this.runRepo.findOne({
      where: { inspectionId },
      relations: ['steps'],
    });
    if (!run) throw new NotFoundException('Workflow run not found');

    const inspection = await this.getInspectionOrThrow(inspectionId);
    const targetOrder = stepOrder ?? run.currentStepOrder;
    const targetStep = run.steps.find((step) => step.stepOrder === targetOrder);
    if (!targetStep) throw new NotFoundException('Workflow step not found');

    if (!targetStep.canDelegate && !isAdmin) {
      throw new ForbiddenException('This step cannot be delegated');
    }

    await this.assertUserCanApproveStep(
      inspection,
      targetStep,
      currentUserId,
      isAdmin,
    );

    const eligibleActors = await this.getEligibleApprovers(inspection.projectId);
    const delegate = eligibleActors.find((actor) => actor.userId === newUserId);
    if (!delegate) {
      throw new BadRequestException(
        'Delegate must be an active user from the project team',
      );
    }

    targetStep.assignedUserId = newUserId;
    targetStep.assignedUserIds = [newUserId];
    targetStep.assignedRoleId = null;
    targetStep.comments =
      comments || `Delegated by ${isAdmin ? 'Admin' : `User ${currentUserId}`}`;
    await this.stepRepo.save(targetStep);

    // Notify the delegate that a workflow step has been assigned to them
    const notification = await this.notificationComposer.composeInspectionDelegated({
      projectId: inspection.projectId,
      epsNodeId: inspection.epsNodeId,
      activityLabel: inspection.activity?.activityName || null,
      subjectLabel: `RFI #${inspectionId}`,
      inspectionId,
      levelLabel: `Level ${targetOrder}`,
      delegateName: delegate.name,
    });
    this.pushService
      .sendToProjectUsers(
        inspection.projectId,
        [newUserId],
        notification.title,
        notification.body,
        {
          inspectionId: String(inspectionId),
          ...notification.data,
        },
      )
      .catch(() => {
        /* non-fatal */
      });

    await this.auditService.log(
      currentUserId,
      'QUALITY',
      'DELEGATE_WORKFLOW_STEP',
      String(inspectionId),
      inspection.epsNodeId,
      {
        stepOrder: targetOrder,
        from: currentUserId,
        to: newUserId,
        comments,
      },
    );

    return (await this.getWorkflowState(inspectionId))!;
  }
}
