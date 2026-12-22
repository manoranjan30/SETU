import {
  ProjectApprovalActorsService,
  requiredVendorApprovalPermissions,
} from './project-approval-actors.service';
import { ReleaseStrategyService } from '../planning/release-strategy.service';
import { ApprovalRuntimeService } from './approval-runtime.service';
import { ReleaseStrategyApproverMode } from '../planning/entities/release-strategy-step.entity';
import { ReleaseStrategyStatus } from '../planning/entities/release-strategy.entity';

const role = (id: number, templateId: number | null, level: number | null) => ({
  id,
  name: `role-${id}`,
  tempRoleTemplateId: templateId,
  vendorRoleLevel: level,
  isActive: true,
});
const qc1 = role(10, 5, 1);
const qc2 = role(11, 5, 2);
const other = role(12, 6, 1);
const internal = role(13, null, null);
const user = (id: number, isTempUser = true) => ({
  id,
  displayName: `User ${id}`,
  isTempUser,
  isActive: true,
});
const template = (
  id: number,
  permissions = ['QUALITY.INSPECTION.APPROVE'],
) => ({
  id,
  name: `Template ${id}`,
  isActive: true,
  allowedPermissions: permissions,
});
const grant = (
  id: number,
  userId: number,
  projectId: number,
  templateId = 5,
  level = 1,
  permissions?: string[],
) => ({
  id,
  userId,
  user: user(userId),
  projectId,
  tempRoleTemplateId: templateId,
  vendorApprovalRoleLevel: level,
  tempRoleTemplate: template(templateId, permissions),
  status: 'ACTIVE',
  expiryDate: new Date(Date.now() + 3600000),
  workOrder: {
    projectId,
    status: 'ACTIVE',
    orderValidityEnd: new Date(Date.now() + 3600000),
  },
});
const membership = (
  projectId: number,
  userId: number,
  roles: any[],
  isTempUser = true,
) => ({
  project: { id: projectId },
  user: user(userId, isTempUser),
  roles,
  status: 'ACTIVE',
});

function setup(
  grants: any[],
  assignments: any[],
  activeRoles = [qc1, qc2, other, internal],
) {
  const service = new ProjectApprovalActorsService(
    {
      find: jest.fn(async ({ where }) =>
        assignments.filter(
          (row) =>
            row.project.id === where.project.id && row.status === where.status,
        ),
      ),
    } as any,
    {
      find: jest.fn(async ({ where }) =>
        grants.filter((row) => row.projectId === where.projectId),
      ),
    } as any,
    { find: jest.fn().mockResolvedValue(activeRoles) } as any,
    { find: jest.fn().mockResolvedValue([template(5), template(6)]) } as any,
  );
  const strategy = {
    id: 1,
    projectId: 7,
    name: 'QC',
    status: ReleaseStrategyStatus.ACTIVE,
    moduleCode: 'QUALITY',
    processCode: 'RFI_APPROVAL',
    documentType: 'FLOOR_RFI',
    conditions: [],
    steps: [
      {
        id: 1,
        sequence: 1,
        levelNo: 1,
        stepName: 'QC',
        approverMode: ReleaseStrategyApproverMode.PROJECT_ROLE,
        roleId: 11,
        minApprovalsRequired: 1,
        canDelegate: true,
      },
    ],
  };
  const strategyRepo = {
    find: jest.fn().mockResolvedValue([strategy]),
    findOne: jest.fn().mockResolvedValue(strategy),
  };
  const release = new ReleaseStrategyService(
    strategyRepo as any,
    {} as any,
    {} as any,
    {} as any,
    service,
    {} as any,
    {} as any,
  );
  const context = {
    projectId: 7,
    moduleCode: 'QUALITY',
    processCode: 'RFI_APPROVAL',
    documentType: 'FLOOR_RFI',
  };
  return {
    service,
    release,
    strategy,
    context,
    runtime: new ApprovalRuntimeService(release, {} as any),
  };
}

describe('Shared project approval actors', () => {
  it('keeps real vendor levels separate and exposes unassigned roles only in the directory', async () => {
    const { service } = setup(
      [grant(1, 1, 7), grant(2, 2, 7, 5, 2)],
      [
        membership(7, 1, [qc1]),
        membership(7, 2, [qc2]),
        membership(7, 9, [internal], false),
      ],
    );
    const directory = await service.getDirectory(7);
    expect(
      directory.actors.map((actor) => [actor.userId, actor.projectRoleIds]),
    ).toEqual([
      [1, [10]],
      [2, [11]],
      [9, [13]],
    ]);
    expect(directory.roles.map((item) => item.id)).toEqual(
      expect.arrayContaining([10, 11, 12, 13]),
    );
    expect(directory.actors.some((actor) => actor.userId <= 0)).toBe(false);
  });

  it('uses the current grant instead of a stale role only within an active project membership', async () => {
    const { service, runtime } = setup(
      [grant(1, 1, 7, 5, 2), grant(2, 1, 8, 6), grant(3, 2, 7)],
      [membership(7, 1, [other]), membership(8, 1, [other])],
    );
    await expect(runtime.getProjectRoleIds(7, 1)).resolves.toEqual([11]);
    await expect(runtime.getProjectRoleIds(8, 1)).resolves.toEqual([12]);
    await expect(runtime.getProjectRoleIds(7, 2)).resolves.toEqual([]);
    expect((await service.getDirectory(7)).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 1,
          reason: expect.stringContaining('out of date'),
        }),
        expect.objectContaining({
          userId: 2,
          reason: expect.stringContaining('No active'),
        }),
      ]),
    );
  });

  it('does not revive expired, suspended, inactive or wrong-project grants or use an older grant', async () => {
    const suspended = { ...grant(5, 1, 7), status: 'SUSPENDED' };
    const expired = { ...grant(6, 2, 7), expiryDate: new Date(0) };
    const wrongProject = {
      ...grant(7, 3, 7),
      workOrder: { ...grant(7, 3, 8).workOrder },
    };
    const disabled = {
      ...grant(8, 4, 7),
      user: { ...user(4), isActive: false },
    };
    const { service } = setup(
      [
        grant(1, 1, 7),
        suspended,
        expired,
        wrongProject,
        disabled,
        grant(9, 5, 8),
      ],
      [1, 2, 3, 4, 5].map((id) => membership(7, id, [qc1])),
    );
    await expect(service.getActors(7)).resolves.toEqual([]);
  });

  it('resolves the same real approver in simulation, runtime and stored role matching', async () => {
    const { release, context, runtime, strategy } = setup(
      [
        grant(1, 1, 7, 5, 2),
        grant(2, 2, 7, 5, 2, ['QUALITY.INSPECTION.READ']),
        grant(3, 3, 7),
      ],
      [
        membership(7, 1, [qc2]),
        membership(7, 2, [qc2]),
        membership(7, 3, [qc1]),
      ],
    );
    const simulation = await release.simulateStrategy(7, 1, context);
    const resolution = await release.resolveStrategy(7, context);
    expect(
      simulation.resolvedSteps[0].approvers.map((actor) => actor.userId),
    ).toEqual([1]);
    expect(
      resolution.matchedStrategy?.resolvedSteps[0].approvers.map(
        (actor) => actor.userId,
      ),
    ).toEqual([1]);
    expect(simulation.resolvedSteps[0].canDelegate).toBe(true);
    expect(await runtime.getProjectRoleIds(7, 1)).toContain(
      strategy.steps[0].roleId,
    );
    strategy.steps[0].minApprovalsRequired = 2;
    expect(
      (await release.simulateStrategy(7, 1, context)).resolvedSteps[0]
        .resolutionIssue,
    ).toContain('Missing project approval permissions');
    expect(strategy.steps[0].roleId).toBe(11);
  });

  it('reports unassigned roles as unresolved and does not treat templates as human approvers', async () => {
    const { release, context } = setup([], []);
    const simulation = await release.simulateStrategy(7, 1, context);
    expect(simulation.resolvedSteps[0].approvers).toEqual([]);
    expect(simulation.resolvedSteps[0].resolutionIssue).toContain('0 eligible');
    await expect(
      (release as any).assertActivationAllowed(7, 1),
    ).rejects.toThrow('no eligible approvers');
  });

  it('does not expose a disabled vendor membership or role as an approver', async () => {
    const { service } = setup(
      [grant(1, 1, 7), grant(2, 2, 7, 5, 2)],
      [
        { ...membership(7, 1, [qc1]), status: 'INACTIVE' },
        membership(7, 2, [qc2]),
      ],
      [qc1, other, internal],
    );
    await expect(service.getActors(7)).resolves.toEqual([]);
  });

  it('keeps workflow-specific permissions distinct', () => {
    expect(
      requiredVendorApprovalPermissions('CARD_APPROVAL', 'CONCRETE_POUR_CARD'),
    ).toEqual(['QUALITY.POUR_CARD.APPROVE']);
    expect(
      requiredVendorApprovalPermissions('CARD_APPROVAL', 'PRE_POUR_CLEARANCE'),
    ).toEqual(['QUALITY.POUR_CLEARANCE.APPROVE']);
    expect(requiredVendorApprovalPermissions('SNAG_RELEASE_APPROVAL')).toEqual([
      'QUALITY.SNAG.APPROVE',
    ]);
    expect(
      requiredVendorApprovalPermissions('MATERIAL_TEST_RESULT_APPROVAL'),
    ).toEqual(['QUALITY.MATERIAL_TEST.APPROVE']);
  });
});
