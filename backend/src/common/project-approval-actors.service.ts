import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  AssignmentStatus,
  UserProjectAssignment,
} from '../projects/entities/user-project-assignment.entity';
import { Role } from '../roles/role.entity';
import { TempUser } from '../temp-user/entities/temp-user.entity';
import { TempRoleTemplate } from '../temp-user/entities/temp-role-template.entity';
import {
  activeVendorGrants,
  vendorGrantPermissions,
} from '../temp-user/vendor-project-access';

export type ApprovalRole = {
  id: number;
  name: string;
  displayName: string;
  tempRoleTemplateId: number | null;
  vendorRoleLevel: number | null;
};

export type EligibleApproverDto = {
  userId: number;
  displayName: string;
  sourceType: 'PERMANENT' | 'TEMP_VENDOR';
  projectRoleIds: number[];
  projectRoleNames: string[];
  projectRoles: ApprovalRole[];
  companyLabel: string;
  primaryRoleLabel: string | null;
  vendorId?: number | null;
  workOrderId?: number | null;
  activeStatus: string;
  expiryDate?: string | null;
  vendorPermissions?: string[];
};

export type VendorApprovalDiagnostic = {
  userId: number;
  displayName: string;
  templateId: number;
  vendorRoleLevel: number;
  reason: string;
};

export function requiredVendorApprovalPermissions(
  processCode: string,
  documentType?: string | null,
): string[] {
  switch (processCode?.toUpperCase()) {
    case 'RFI_APPROVAL':
    case 'QA_QC_APPROVAL':
    case 'INSPECTION_APPROVAL':
      return [
        'QUALITY.INSPECTION.STAGE_APPROVE',
        'QUALITY.INSPECTION.FINAL_APPROVE',
      ];
    case 'SNAG_RELEASE_APPROVAL':
      return ['QUALITY.SNAG.APPROVE'];
    case 'MATERIAL_ITP_APPROVAL':
      return ['QUALITY.MATERIAL_ITP.APPROVE'];
    case 'MATERIAL_TEST_RESULT_APPROVAL':
      return ['QUALITY.MATERIAL_TEST.APPROVE'];
    case 'CARD_APPROVAL':
      if (documentType?.toUpperCase() === 'CONCRETE_POUR_CARD')
        return ['QUALITY.POUR_CARD.APPROVE'];
      if (documentType?.toUpperCase() === 'PRE_POUR_CLEARANCE')
        return ['QUALITY.POUR_CLEARANCE.APPROVE'];
      return ['QUALITY.POUR_CARD.APPROVE', 'QUALITY.POUR_CLEARANCE.APPROVE'];
    default:
      return [];
  }
}

export function hasApprovalPermissions(
  actor: EligibleApproverDto,
  required: string[],
): boolean {
  return (
    actor.userId > 0 &&
    (actor.sourceType !== 'TEMP_VENDOR' ||
      required.every((permission) =>
        actor.vendorPermissions?.includes(permission),
      ))
  );
}

@Injectable()
export class ProjectApprovalActorsService {
  constructor(
    @InjectRepository(UserProjectAssignment)
    private readonly assignments: Repository<UserProjectAssignment>,
    @InjectRepository(TempUser) private readonly grants: Repository<TempUser>,
    @InjectRepository(Role) private readonly roles: Repository<Role>,
    @InjectRepository(TempRoleTemplate)
    private readonly templates: Repository<TempRoleTemplate>,
  ) {}

  async getActors(projectId: number): Promise<EligibleApproverDto[]> {
    return (await this.getDirectory(projectId)).actors;
  }

  async getDirectory(projectId: number) {
    const [assignments, grants, roles, templates] = await Promise.all([
      this.assignments.find({
        where: { project: { id: projectId }, status: AssignmentStatus.ACTIVE },
        relations: ['user', 'roles'],
      }),
      this.grants.find({
        where: { projectId },
        relations: ['user', 'vendor', 'workOrder', 'tempRoleTemplate'],
      }),
      this.roles.find({ where: { isActive: true }, loadEagerRelations: false }),
      this.templates.find({ where: { isActive: true } }),
    ]);
    const activeTemplates = new Map(
      templates.map((template) => [template.id, template]),
    );
    const roleMap = new Map<number, ApprovalRole>();
    for (const role of roles) {
      const template = role.tempRoleTemplateId
        ? activeTemplates.get(role.tempRoleTemplateId)
        : undefined;
      if (role.tempRoleTemplateId && !template) continue;
      roleMap.set(role.id, {
        id: role.id,
        name: role.name,
        displayName: template
          ? `${template.name} - Vendor Approver ${role.vendorRoleLevel || 1}`
          : role.name,
        tempRoleTemplateId: role.tempRoleTemplateId,
        vendorRoleLevel: template ? role.vendorRoleLevel || 1 : null,
      });
    }
    const actors = new Map<number, EligibleApproverDto>();
    const options = new Map<number, ApprovalRole>();
    const diagnostics: VendorApprovalDiagnostic[] = [];
    const activeVendorAssignments = new Map<number, Role[]>();
    for (const role of roleMap.values()) {
      if (role.tempRoleTemplateId) options.set(role.id, role);
    }
    for (const assignment of assignments) {
      const user = assignment.user;
      if (!user?.isActive) continue;
      if (user.isTempUser) {
        activeVendorAssignments.set(user.id, [
          ...(activeVendorAssignments.get(user.id) || []),
          ...(assignment.roles || []),
        ]);
        continue;
      }
      const projectRoles = new Map(
        (actors.get(user.id)?.projectRoles || []).map((role) => [
          role.id,
          role,
        ]),
      );
      for (const assigned of assignment.roles || []) {
        const role = roleMap.get(assigned.id);
        if (role) {
          projectRoles.set(role.id, role);
          options.set(role.id, role);
        }
      }
      const list = [...projectRoles.values()];
      actors.set(user.id, {
        userId: user.id,
        displayName: user.displayName || user.username || 'User',
        sourceType: 'PERMANENT',
        projectRoleIds: list.map((role) => role.id),
        projectRoleNames: list.map((role) => role.displayName),
        projectRoles: list,
        companyLabel: 'Internal Team',
        primaryRoleLabel: list[0]?.displayName || null,
        activeStatus: 'ACTIVE',
      });
    }

    const latest = new Map<number, TempUser>();
    for (const grant of grants) {
      if (grant.projectId !== projectId) continue;
      if (!latest.has(grant.userId) || latest.get(grant.userId)!.id < grant.id)
        latest.set(grant.userId, grant);
    }
    for (const grant of latest.values()) {
      const level = grant.vendorApprovalRoleLevel || 1;
      const displayName =
        grant.user?.displayName || grant.user?.username || 'Vendor user';
      const report = (reason: string) =>
        diagnostics.push({
          userId: grant.userId,
          displayName,
          templateId: grant.tempRoleTemplateId,
          vendorRoleLevel: level,
          reason,
        });
      if (!grant.user?.isActive || !grant.user.isTempUser) {
        report('Vendor account inactive or invalid');
        continue;
      }
      if (!activeVendorGrants([grant]).length) {
        report(
          'Vendor access suspended, expired, inactive template or invalid work order',
        );
        continue;
      }
      if (!activeVendorAssignments.has(grant.userId)) {
        report('No active project team assignment; review vendor assignment');
        continue;
      }
      // The current project grant is authoritative for template and level. Never inherit a stale role or another project's role.
      const projectRoles = [...roleMap.values()].filter(
        (role) =>
          role.tempRoleTemplateId === grant.tempRoleTemplateId &&
          role.vendorRoleLevel === level,
      );
      if (!projectRoles.length) {
        report(
          'No active role exists for the assigned vendor template and level',
        );
        continue;
      }
      if (
        !activeVendorAssignments
          .get(grant.userId)!
          .some((role) =>
            projectRoles.some((current) => current.id === role.id),
          )
      ) {
        report(
          'Project team role is out of date; current vendor access assignment used',
        );
      }
      actors.set(grant.userId, {
        userId: grant.userId,
        displayName,
        sourceType: 'TEMP_VENDOR',
        projectRoleIds: projectRoles.map((role) => role.id),
        projectRoleNames: projectRoles.map((role) => role.displayName),
        projectRoles,
        companyLabel: grant.vendor?.name || 'Vendor',
        primaryRoleLabel: projectRoles[0].displayName,
        vendorId: grant.vendorId,
        workOrderId: grant.workOrderId,
        activeStatus: grant.status,
        expiryDate: grant.expiryDate?.toString(),
        vendorPermissions: vendorGrantPermissions(grant),
      });
    }
    return {
      actors: [...actors.values()].sort((a, b) =>
        a.displayName.localeCompare(b.displayName),
      ),
      roles: [...options.values()].sort((a, b) =>
        a.displayName.localeCompare(b.displayName),
      ),
      diagnostics,
    };
  }
}
