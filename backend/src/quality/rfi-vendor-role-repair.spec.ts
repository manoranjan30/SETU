import { planRfiVendorRoleRepair } from './rfi-vendor-role-repair';
import { InspectionWorkflowService } from './inspection-workflow.service';
import { InspectionStatus } from './entities/quality-inspection.entity';
import { WorkflowRunStatus } from './entities/inspection-workflow-run.entity';
import { WorkflowStepStatus } from './entities/inspection-workflow-step.entity';

function fixture() {
  const roles = [
    { id: 10, tempRoleTemplateId: 5, vendorRoleLevel: 1 },
    { id: 11, tempRoleTemplateId: 5, vendorRoleLevel: 2 },
    { id: 20, tempRoleTemplateId: 6, vendorRoleLevel: 2 },
  ];
  const actor = {
    userId: 42,
    sourceType: 'TEMP_VENDOR',
    projectRoleIds: [11],
    vendorPermissions: [
      'QUALITY.INSPECTION.STAGE_APPROVE',
      'QUALITY.INSPECTION.FINAL_APPROVE',
    ],
  };
  const inspection = {
    id: 9,
    projectId: 7,
    status: InspectionStatus.PARTIALLY_APPROVED,
    isLocked: false,
    processCode: 'RFI_APPROVAL',
    documentType: 'FLOOR_RFI',
  };
  const steps = [1, 2, 3, 4].map((n) => ({
    id: n + 100,
    runId: 5,
    stepOrder: n,
    stepName: `Level ${n} Approval`,
    assignedRoleId: n === 2 ? 10 : n + 30,
    approverMode: 'PROJECT_ROLE',
    status: WorkflowStepStatus.PENDING,
    minApprovalsRequired: 1,
    canDelegate: true,
    currentApprovalCount: 0,
    approvedUserIds: [],
  }));
  const run = {
    id: 5,
    inspectionId: 9,
    inspection,
    status: WorkflowRunStatus.IN_PROGRESS,
    releaseStrategyId: 8,
    releaseStrategyVersion: 1,
    currentStepOrder: 1,
    moduleCode: 'QUALITY',
    processCode: 'RFI_APPROVAL',
    documentType: null,
    steps,
  };
  const strategy = {
    id: 8,
    projectId: 7,
    status: 'ACTIVE',
    version: 2,
    moduleCode: 'QUALITY',
    processCode: 'RFI_APPROVAL',
    documentType: null,
    steps: steps.map((s) => ({
      levelNo: s.stepOrder,
      stepName: s.stepName,
      roleId: s.stepOrder === 2 ? 11 : s.assignedRoleId,
      approverMode: 'PROJECT_ROLE',
      minApprovalsRequired: 1,
      canDelegate: true,
    })),
  };
  return { roles, actor, inspection, run, strategy, steps };
}

describe('Existing RFI vendor QC role correction', () => {
  it('repairs the legacy L1 role to the configured L2 role while leaving other levels unchanged', () => {
    const f = fixture();
    expect(
      planRfiVendorRoleRepair(
        f.run as any,
        f.inspection as any,
        f.strategy as any,
        f.roles as any,
        [f.actor] as any,
      ),
    ).toEqual([{ stepId: 102, stepOrder: 2, oldRoleId: 10, newRoleId: 11 }]);
    expect(f.steps[1].assignedRoleId).toBe(10);
  });

  it.each([
    'different project',
    'different template',
    'completed inspection',
    'completed step',
    'delegated step',
    'partially signed step',
    'old role staffed',
    'no approval permission',
    'unchanged strategy version',
    'changed workflow structure',
  ])('does not repair %s', (kind) => {
    const f = fixture();
    const actors = [f.actor];
    switch (kind) {
      case 'different project':
        f.strategy.projectId = 8;
        break;
      case 'different template':
        f.strategy.steps[1].roleId = 20;
        f.actor.projectRoleIds = [20];
        break;
      case 'completed inspection':
        f.inspection.status = InspectionStatus.APPROVED;
        break;
      case 'completed step':
        f.steps[1].status = WorkflowStepStatus.COMPLETED;
        break;
      case 'delegated step':
        Object.assign(f.steps[1], { assignedUserId: 99, assignedRoleId: null });
        break;
      case 'partially signed step':
        f.steps[1].currentApprovalCount = 1;
        break;
      case 'old role staffed':
        actors.push({ ...f.actor, userId: 99, projectRoleIds: [10] });
        break;
      case 'no approval permission':
        f.actor.vendorPermissions = [];
        break;
      case 'unchanged strategy version':
        f.strategy.version = 1;
        break;
      case 'changed workflow structure':
        f.strategy.steps.pop();
        break;
    }
    expect(
      planRfiVendorRoleRepair(
        f.run as any,
        f.inspection as any,
        f.strategy as any,
        f.roles as any,
        actors as any,
      ),
    ).toEqual([]);
  });

  it.each([false, true])(
    'preserves recorded signatures and authorizes the corrected role (level 2 already signed: %s)',
    async (signed) => {
      const f = fixture();
      const signatures = [
        {
          workflowStepId: 101,
          approvalLevelOrder: 1,
          actionType: 'STAGE_APPROVE',
          signerDisplayName: 'RangaSwamy',
        },
      ];
      if (signed)
        signatures.push({
          workflowStepId: 102,
          approvalLevelOrder: 2,
          actionType: 'STAGE_APPROVE',
          signerDisplayName: 'Original checker',
        });
      const saved = JSON.stringify(signatures);
      const manager = {
        findOne: jest.fn(async (entity) =>
          entity.name === 'QualityInspection'
            ? f.inspection
            : entity.name === 'InspectionWorkflowRun'
              ? f.run
              : f.strategy,
        ),
        find: jest.fn(async (entity) =>
          entity.name === 'QualitySignature' ? signatures : f.steps,
        ),
        update: jest.fn(async (_entity, where, patch) => {
          Object.assign(f.steps.find((s) => s.id === where.id)!, patch);
          return { affected: 1 };
        }),
        save: jest.fn(),
      };
      const service = Object.create(
        InspectionWorkflowService.prototype,
      ) as InspectionWorkflowService;
      Object.assign(service, {
        runRepo: { manager: { transaction: (fn: any) => fn(manager) } },
        stepRepo: { find: jest.fn(async () => f.steps) },
        releaseStrategyService: {
          listStrategies: jest.fn(async () => [f.strategy]),
          getApprovalDirectory: jest.fn(async () => ({
            roles: f.roles,
            actors: [f.actor],
          })),
          matchesStrategy: jest.fn(() => true),
        },
        approvalRuntimeService: {
          getProjectActor: jest.fn(async () => f.actor),
        },
      });
      await service.repairLegacyVendorAssignments(
        f.inspection as any,
        f.run as any,
        42,
      );
      const eligible = await service.getEligibleApprovalStepsForUser(
        9,
        42,
        false,
        f.run as any,
      );
      expect(eligible.map((step) => step.stepOrder)).toEqual(signed ? [] : [2]);
      expect(f.steps[0].assignedRoleId).toBe(31);
      expect(JSON.stringify(signatures)).toBe(saved);
      expect(manager.update).toHaveBeenCalledTimes(signed ? 0 : 1);
      if (!signed)
        expect(manager.save).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            action: 'REPAIR_LEGACY_VENDOR_APPROVAL_ROLE',
            projectId: 7,
          }),
        );
    },
  );
});
