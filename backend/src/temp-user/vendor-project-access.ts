import { expandPermissions } from '../auth/permission-config';
import type { TempUser } from './entities/temp-user.entity';

export function vendorValidityDeadline(value: Date | string): number {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T23:59:59.999+05:30`).getTime();
  }
  return new Date(value).getTime();
}

export function vendorGrantDeadline(grant: TempUser): number {
  const order = grant.workOrder;
  if (grant.status !== 'ACTIVE' || !grant.projectId || !order ||
      !['ACTIVE', 'IN_PROGRESS'].includes(order.status) ||
      Number(order.projectId) !== Number(grant.projectId) ||
      !grant.expiryDate || !order.orderValidityEnd) return 0;
  return Math.min(vendorValidityDeadline(grant.expiryDate), vendorValidityDeadline(order.orderValidityEnd));
}

export function activeVendorGrants(grants: TempUser[], now = Date.now()): TempUser[] {
  const latestByProject = new Map<number, TempUser>();
  for (const grant of grants) {
    const current = latestByProject.get(grant.projectId);
    if (!current || grant.id > current.id) latestByProject.set(grant.projectId, grant);
  }
  return [...latestByProject.values()].filter((grant) =>
    grant.tempRoleTemplate?.isActive && vendorGrantDeadline(grant) > now,
  );
}

export function vendorGrantPermissions(grant: TempUser): string[] {
  const permissions = new Set(grant.tempRoleTemplate?.allowedPermissions || []);
  permissions.add('EPS.NODE.READ');
  if ([...permissions].some((code) => code.startsWith('QUALITY.'))) permissions.add('QUALITY.DASHBOARD.READ');
  if (['RAISE', 'READ', 'APPROVE'].some((action) => permissions.has(`QUALITY.INSPECTION.${action}`)) ||
      permissions.has('QUALITY.OBSERVATION.CREATE') || permissions.has('QUALITY.OBSERVATION.RESOLVE')) {
    permissions.add('QUALITY.ACTIVITYLIST.READ');
    permissions.add('QUALITY.ACTIVITY.READ');
  }
  if (permissions.has('QUALITY.INSPECTION.APPROVE')) {
    permissions.add('QUALITY.INSPECTION.STAGE_APPROVE');
    permissions.add('QUALITY.INSPECTION.FINAL_APPROVE');
  }
  if (permissions.has('EXECUTION.ENTRY.CREATE') || permissions.has('EXECUTION.ENTRY.UPDATE')) permissions.add('EXECUTION.ENTRY.READ');
  return expandPermissions([...permissions]);
}
