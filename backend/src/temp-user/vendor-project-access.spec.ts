import { ForbiddenException } from '@nestjs/common';
import { PermissionsGuard } from '../auth/permissions.guard';
import { JwtStrategy } from '../auth/jwt.strategy';
import { QualityInspection } from '../quality/entities/quality-inspection.entity';
import { EpsNodeType } from '../eps/eps.entity';
import { TempUser } from './entities/temp-user.entity';
import {
  activeVendorGrants,
  vendorGrantPermissions,
} from './vendor-project-access';
import {
  assertVendorProject,
  resolveVendorRequestProject,
} from './vendor-request-project';
import { SnagController } from '../snag/snag.controller';

function grant(projectId: number, permissions: string[], status = 'ACTIVE') {
  return {
    id: projectId,
    projectId,
    vendorId: 10,
    workOrderId: projectId * 10,
    status,
    expiryDate: new Date(Date.now() + 3600_000),
    workOrder: {
      projectId,
      status: 'ACTIVE',
      orderValidityEnd: new Date(Date.now() + 1800_000),
    },
    tempRoleTemplate: { isActive: true, allowedPermissions: permissions },
  } as TempUser;
}

describe('Vendor project permissions', () => {
  it('lets a project snag rectifier load both overview requests without config or approval rights', () => {
    const user = {
      isTempUser: true,
      projectPermissions: {
        2: vendorGrantPermissions(grant(2, ['QUALITY.SNAG.UPDATE'])),
        3: vendorGrantPermissions(grant(3, ['QUALITY.INSPECTION.READ'])),
      },
    };
    const guard = new PermissionsGuard({
      get: (_key: string, handler: any) =>
        Reflect.getMetadata('permissions', handler),
    } as any);
    const context = (handler: any, projectId: number) =>
      ({
        getHandler: () => handler,
        switchToHttp: () => ({
          getRequest: () => ({ vendorProjectId: projectId, user }),
        }),
      }) as any;
    for (const handler of [
      SnagController.prototype.listUnits,
      SnagController.prototype.listProcessSteps,
      SnagController.prototype.listActivityMap,
    ]) {
      expect(guard.canActivate(context(handler, 2))).toBe(true);
      expect(() => guard.canActivate(context(handler, 3))).toThrow(
        ForbiddenException,
      );
    }
    expect(() =>
      guard.canActivate(context(SnagController.prototype.createProcessStep, 2)),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(context(SnagController.prototype.closeItem, 2)),
    ).toThrow(ForbiddenException);
  });
  it('keeps valid projects when a newer project grant is suspended or expired', () => {
    const expired = grant(3, []);
    expired.expiryDate = new Date(0);
    expect(
      activeVendorGrants([
        grant(1, []),
        grant(2, [], 'SUSPENDED'),
        expired,
      ]).map((row) => row.projectId),
    ).toEqual([1]);
  });

  it('does not fall back to an older assignment in the same project after suspension', () => {
    const original = grant(1, ['QUALITY.INSPECTION.APPROVE']);
    const replacement = { ...grant(1, [], 'SUSPENDED'), id: 20 };
    expect(activeVendorGrants([replacement, original])).toEqual([]);
  });

  it('does not use flattened approval permissions from a different project', () => {
    const approve = 'QUALITY.INSPECTION.APPROVE';
    const user = {
      isTempUser: true,
      permissions: [approve],
      vendorProjects: { 1: {}, 2: {} },
      projectPermissions: {
        1: vendorGrantPermissions(grant(1, [approve])),
        2: vendorGrantPermissions(grant(2, ['QUALITY.INSPECTION.READ'])),
      },
    };
    const guard = new PermissionsGuard({
      get: () => ['QUALITY.INSPECTION.STAGE_APPROVE'],
    } as any);
    const context = (vendorProjectId?: number) =>
      ({
        getHandler: () => undefined,
        switchToHttp: () => ({ getRequest: () => ({ vendorProjectId, user }) }),
      }) as any;
    expect(guard.canActivate(context(1))).toBe(true);
    expect(() => guard.canActivate(context(2))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context())).toThrow(ForbiddenException);
    expect(() => assertVendorProject(user, 3)).toThrow(ForbiddenException);
  });

  it('uses actual record ownership and rejects conflicting project IDs', async () => {
    const manager = {
      getRepository: jest.fn().mockReturnValue({
        findOne: jest.fn().mockResolvedValue({ projectId: 2 }),
      }),
    } as any;
    const request = {
      route: { path: '/api/quality/inspections/:id/stages/:stageId/approve' },
      params: { id: '10' },
    };
    await expect(resolveVendorRequestProject(manager, request)).resolves.toBe(
      2,
    );
    expect(manager.getRepository).toHaveBeenCalledWith(QualityInspection);
    await expect(
      resolveVendorRequestProject(manager, {
        ...request,
        query: { projectId: '1' },
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('checks floor ownership using the EPS parent chain', async () => {
    const nodes = new Map([
      [8, { id: 8, type: EpsNodeType.FLOOR, parentId: 7 }],
      [7, { id: 7, type: EpsNodeType.TOWER, parentId: 2 }],
      [2, { id: 2, type: EpsNodeType.PROJECT, parentId: 1 }],
    ]);
    const manager = {
      getRepository: () => ({
        findOne: ({ where }) => Promise.resolve(nodes.get(where.id)),
      }),
    } as any;
    const request = {
      route: { path: '/api/quality/inspections' },
      body: { epsNodeId: 8, projectId: 2 },
    };
    await expect(resolveVendorRequestProject(manager, request)).resolves.toBe(
      2,
    );
    await expect(
      resolveVendorRequestProject(manager, {
        ...request,
        body: { epsNodeId: 8, projectId: 3 },
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('recalculates assignments on requests using the same login token', async () => {
    const first = grant(1, ['QUALITY.INSPECTION.READ']);
    const second = grant(2, ['QUALITY.SNAG.UPDATE']);
    const repo = {
      manager: {
        findOneBy: jest
          .fn()
          .mockResolvedValue({ isActive: true, isTempUser: true }),
      },
      find: jest.fn().mockResolvedValue([first, second]),
    } as any;
    const validate = new JwtStrategy(repo);
    const payload = {
      sub: 8,
      isTempUser: true,
      permissions: ['Admin'],
      project_ids: [999],
    };
    const request = {
      route: { path: '/snag/:projectId/units' },
      params: { projectId: '2' },
    };
    await expect(validate.validate(request, payload)).resolves.toMatchObject({
      project_ids: [1, 2],
      vendorContext: { projectId: 2, workOrderId: 20 },
    });
    second.status = 'SUSPENDED';
    await expect(validate.validate(request, payload)).resolves.toMatchObject({
      project_ids: [1],
      vendorContext: null,
    });
  });
});
