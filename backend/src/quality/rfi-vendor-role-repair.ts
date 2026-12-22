import {
  ApprovalRole,
  EligibleApproverDto,
  hasApprovalPermissions,
  requiredVendorApprovalPermissions,
} from '../common/project-approval-actors.service';
import {
  ReleaseStrategy,
  ReleaseStrategyStatus,
} from '../planning/entities/release-strategy.entity';
import {
  InspectionWorkflowRun,
  WorkflowRunStatus,
} from './entities/inspection-workflow-run.entity';
import {
  InspectionWorkflowStep,
  WorkflowStepStatus,
} from './entities/inspection-workflow-step.entity';
import {
  InspectionStatus,
  QualityInspection,
} from './entities/quality-inspection.entity';

export function isOpenRfiRun(
  run: InspectionWorkflowRun,
  inspection: Pick<QualityInspection, 'id' | 'isLocked' | 'status'>,
) {
  return (
    run.inspectionId === inspection.id &&
    run.status === WorkflowRunStatus.IN_PROGRESS &&
    !inspection.isLocked &&
    [InspectionStatus.PENDING, InspectionStatus.PARTIALLY_APPROVED].includes(
      inspection.status,
    ) &&
    !!run.releaseStrategyId &&
    run.releaseStrategyVersion != null
  );
}

export function canRepairRoleStep(step: InspectionWorkflowStep) {
  return (
    [
      WorkflowStepStatus.WAITING,
      WorkflowStepStatus.PENDING,
      WorkflowStepStatus.IN_PROGRESS,
    ].includes(step.status) &&
    step.approverMode === 'PROJECT_ROLE' &&
    !!step.assignedRoleId &&
    !step.assignedUserId &&
    !step.assignedUserIds?.length &&
    !step.signatureId &&
    !step.completedAt &&
    !step.currentApprovalCount &&
    !step.approvedUserIds?.length
  );
}

// Legacy editor stored the first vendor role even when the intended checker was at level 2.
// Only repair a now-unstaffed old role to an explicitly configured, staffed level 2 of the same template.
export function planRfiVendorRoleRepair(
  run: InspectionWorkflowRun,
  inspection: QualityInspection,
  strategy: ReleaseStrategy,
  roles: ApprovalRole[],
  actors: EligibleApproverDto[],
) {
  if (
    !isOpenRfiRun(run, inspection) ||
    strategy.id !== run.releaseStrategyId ||
    strategy.projectId !== inspection.projectId ||
    strategy.status !== ReleaseStrategyStatus.ACTIVE ||
    strategy.version <= run.releaseStrategyVersion! ||
    strategy.moduleCode !== run.moduleCode ||
    strategy.processCode !== run.processCode ||
    (strategy.documentType || null) !== (run.documentType || null)
  )
    return [];
  const steps = run.steps || [];
  const configured = strategy.steps || [];
  if (
    steps.length !== configured.length ||
    new Set(configured.map((s) => s.levelNo)).size !== configured.length ||
    steps.some(
      (step) =>
        !configured.some(
          (s) => s.levelNo === step.stepOrder && s.stepName === step.stepName,
        ),
    )
  )
    return [];
  const byRole = new Map(roles.map((role) => [role.id, role]));
  if (
    !['RFI_APPROVAL', 'QA_QC_APPROVAL', 'INSPECTION_APPROVAL'].includes(
      strategy.processCode,
    )
  )
    return [];
  const permissions = requiredVendorApprovalPermissions(
    strategy.processCode,
    inspection.documentType,
  );
  const staffed = (roleId: number) =>
    actors.some(
      (actor) =>
        actor.projectRoleIds.includes(roleId) &&
        hasApprovalPermissions(actor, permissions),
    );
  return steps.flatMap((step) => {
    if (!canRepairRoleStep(step)) return [];
    const target = configured.find((s) => s.levelNo === step.stepOrder)!;
    if (
      target.approverMode !== 'PROJECT_ROLE' ||
      !target.roleId ||
      target.roleId === step.assignedRoleId ||
      target.minApprovalsRequired !== step.minApprovalsRequired ||
      target.canDelegate !== step.canDelegate
    )
      return [];
    const oldRole = byRole.get(step.assignedRoleId!);
    const newRole = byRole.get(target.roleId);
    if (
      !oldRole?.tempRoleTemplateId ||
      oldRole.vendorRoleLevel !== 1 ||
      newRole?.tempRoleTemplateId !== oldRole.tempRoleTemplateId ||
      newRole.vendorRoleLevel !== 2 ||
      staffed(oldRole.id) ||
      !staffed(newRole.id)
    )
      return [];
    return [
      {
        stepId: step.id,
        stepOrder: step.stepOrder,
        oldRoleId: oldRole.id,
        newRoleId: newRole.id,
      },
    ];
  });
}
