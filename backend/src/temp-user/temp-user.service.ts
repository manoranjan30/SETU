import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { TempUser } from './entities/temp-user.entity';
import { TempRoleTemplate } from './entities/temp-role-template.entity';
import { CreateTempUserDto } from './dto/create-temp-user.dto';
import { User } from '../users/user.entity';
import { WorkOrder } from '../workdoc/entities/work-order.entity';
import { Vendor } from '../workdoc/entities/vendor.entity';
import { ProjectAssignmentService } from '../projects/project-assignment.service';
import { Role } from '../roles/role.entity';
import { ProjectScopeType } from '../projects/entities/user-project-assignment.entity';
import { AuditService } from '../audit/audit.service';
import { randomBytes } from 'crypto';
import { EpsNode, EpsNodeType } from '../eps/eps.entity';
import { AuthRefreshToken } from '../auth/entities/auth-refresh-token.entity';
import { vendorValidityDeadline } from './vendor-project-access';
import { expandPermissions } from '../auth/permission-config';

export function vendorPhoneKey(value: string): string {
  const digits = value.replace(/\D/g, '').replace(/^00/, '');
  return /^91[6-9]\d{9}$/.test(digits) ? digits.slice(2) : digits;
}

type VendorManager = { id: number; roles?: string[]; isTempUser?: boolean };

@Injectable()
export class TempUserService {
  constructor(
    @InjectRepository(TempUser)
    private readonly repo: Repository<TempUser>,
    @InjectRepository(TempRoleTemplate)
    private readonly templateRepo: Repository<TempRoleTemplate>,
    @InjectRepository(WorkOrder)
    private readonly workOrderRepo: Repository<WorkOrder>,
    @InjectRepository(Vendor)
    private readonly vendorRepo: Repository<Vendor>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Role)
    private readonly roleRepo: Repository<Role>,
    private readonly projectAssignmentService: ProjectAssignmentService,
    private readonly auditService: AuditService,
  ) {}

  private async ensureProjectTeamAssignment(
    projectId: number | null | undefined,
    userId: number | null | undefined,
    templateId: number | null | undefined,
    vendorApprovalRoleLevel: number = 1,
    performedByUserId?: number,
    manager?: EntityManager,
  ) {
    if (!projectId || !userId || !templateId) return;

    const level = vendorApprovalRoleLevel === 2 ? 2 : 1;
    const roleName =
      level === 1 ? `TEMP_ROLE_${templateId}` : `TEMP_ROLE_${templateId}_L2`;
    const roleRepo = manager?.getRepository(Role) ?? this.roleRepo;
    if (manager) await manager.query('SELECT pg_advisory_xact_lock(84120, $1)', [templateId]);
    let role = await roleRepo.findOne({
      where: [
        { tempRoleTemplateId: templateId, vendorRoleLevel: level },
        { name: roleName },
      ],
    });
    if (!role) {
      role = roleRepo.create({
        name: roleName,
        description: `Auto-generated Vendor Approver ${level} fallback`,
        tempRoleTemplateId: templateId,
        vendorRoleLevel: level,
      });
      role = await roleRepo.save(role);
    }

    await this.projectAssignmentService.assignUser(
      projectId,
      userId,
      [role.id],
      ProjectScopeType.FULL,
      undefined,
      performedByUserId,
      manager,
    );
  }

  async getVendorsForProject(projectId: number) {
    const workOrders = await this.workOrderRepo.find({
      where: [
        { projectId, status: 'ACTIVE' },
        { projectId, status: 'IN_PROGRESS' },
      ],
      relations: ['vendor'],
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0); // Start of today

    const validWOs = workOrders.filter((wo) => {
      if (!wo.orderValidityEnd) return false;
      const expiry = new Date(wo.orderValidityEnd);
      expiry.setHours(0, 0, 0, 0); // Compare date part only
      return expiry >= today;
    });

    const vendorMap = new Map<number, Vendor>();
    for (const wo of validWOs) {
      if (wo.vendor && !vendorMap.has(wo.vendor.id)) {
        vendorMap.set(wo.vendor.id, wo.vendor);
      }
    }
    return Array.from(vendorMap.values());
  }

  async getWorkOrdersForVendorInProject(vendorId: number, projectId: number) {
    const workOrders = await this.workOrderRepo.find({
      where: [
        { vendor: { id: vendorId }, projectId, status: 'ACTIVE' },
        { vendor: { id: vendorId }, projectId, status: 'IN_PROGRESS' },
      ],
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return workOrders.filter((wo) => {
      if (!wo.orderValidityEnd) return false;
      const expiry = new Date(wo.orderValidityEnd);
      expiry.setHours(0, 0, 0, 0);
      return expiry >= today;
    });
  }

  async assertProjectAccess(actor: VendorManager, projectId: number, permission = 'TEMP_USER.CREATE') {
    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw new BadRequestException('Valid project is required');
    }
    if (!actor.isTempUser && actor.roles?.includes('Admin')) return;
    if (!actor.isTempUser) {
      const assignment = (await this.projectAssignmentService.getUserAssignments(actor.id))
        .find((row) => row.project.id === projectId);
      if (assignment) {
        const account = await this.userRepo.findOne({
          where: { id: actor.id, isActive: true },
          relations: ['permissions', 'roles', 'roles.permissions'],
        });
        const codes = [
          ...(account?.permissions || []),
          ...(account?.roles || []).flatMap((role) => role.permissions || []),
          ...(assignment.roles || []).flatMap((role) => role.permissions || []),
        ].map((row) => row.permissionCode);
        if (account && expandPermissions(codes).includes(permission)) return;
      }
    }
    throw new ForbiddenException('You cannot manage vendor users in this project');
  }

  async assertAssignmentAccess(actor: VendorManager, id: number, permission?: string) {
    const assignment = await this.repo.findOneBy({ id });
    if (!assignment) throw new NotFoundException('Vendor assignment not found');
    await this.assertProjectAccess(actor, assignment.projectId, permission);
    return assignment;
  }

  private publicUser(user: User) {
    return {
      id: user.id, username: user.username, displayName: user.displayName,
      phone: user.phone, email: user.email, designation: user.designation,
      isActive: user.isActive,
    };
  }

  private async matchingUsers(repo: Repository<User>, mobile: string) {
    const key = vendorPhoneKey(mobile);
    // Match both phone and legacy mobile usernames without conflating other country codes.
    const normalized = (column: string) => `regexp_replace(regexp_replace(coalesce(account.${column}, ''), '[^0-9]', '', 'g'), '^00', '')`;
    const phone = normalized('phone');
    const username = normalized('username');
    return repo.createQueryBuilder('account')
      .where(`${phone} IN (:...variants) OR (${username} IN (:...variants) AND account.username ~ '^[+0-9(). -]+$')`, {
        variants: /^[6-9]\d{9}$/.test(key) ? [key, `91${key}`] : [key],
      }).take(2).getMany();
  }

  async importProjects(actor: VendorManager, projectId: number) {
    await this.assertProjectAccess(actor, projectId);
    const projects = actor.roles?.includes('Admin')
      ? await this.repo.manager.findBy(EpsNode, { type: EpsNodeType.PROJECT })
      : (await this.projectAssignmentService.getUserAssignments(actor.id)).map((row) => row.project);
    const eligible = projects.filter((project) => project.id !== projectId);
    const visible = actor.roles?.includes('Admin') ? eligible : (await Promise.all(eligible.map(async (project) => {
      try {
        await this.assertProjectAccess(actor, project.id, 'TEMP_USER.VIEW');
        return project;
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        return null;
      }
    }))).filter((project): project is EpsNode => project !== null);
    return visible
      .map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  private importOption(row: TempUser) {
    return {
      id: row.id, projectId: row.projectId, projectName: row.project?.name,
      vendorName: row.vendor?.name, displayName: row.user.displayName,
      mobile: row.user.phone || row.user.username,
    };
  }

  async importCandidates(actor: VendorManager, projectId: number, sourceProjectId: number) {
    await this.assertProjectAccess(actor, projectId);
    await this.assertProjectAccess(actor, sourceProjectId, 'TEMP_USER.VIEW');
    if (projectId === sourceProjectId) return [];
    const [rows, destination] = await Promise.all([this.repo.find({
      where: { projectId: sourceProjectId, user: { isTempUser: true, isActive: true } },
      relations: ['user', 'project', 'vendor'], order: { id: 'DESC' },
    }), this.repo.find({ where: { projectId }, select: { userId: true } })]);
    const existing = new Set(destination.map((row) => row.userId));
    return [...new Map(rows.filter((row) => !existing.has(row.userId) && vendorPhoneKey(row.user.phone || row.user.username))
      .reverse().map((row) => [row.userId, this.importOption(row)])).values()];
  }

  async matchPhone(actor: VendorManager, projectId: number, mobile: string) {
    await this.assertProjectAccess(actor, projectId);
    if (!/^\+?[0-9(). -]{7,24}$/.test(mobile.trim()) || vendorPhoneKey(mobile).length < 7) return { status: 'none' };
    const users = await this.matchingUsers(this.userRepo, mobile);
    if (!users.length) return { status: 'none' };
    if (users.length !== 1 || !users[0].isTempUser || !users[0].isActive) return { status: 'blocked' };
    const rows = await this.repo.find({
      where: { userId: users[0].id }, relations: ['user', 'vendor', 'project'], order: { id: 'DESC' },
    });
    if (rows.some((row) => row.projectId === projectId)) return { status: 'already-assigned' };
    const visibleProjects = new Set((await this.importProjects(actor, projectId)).map((project) => project.id));
    const source = rows.find((row) => visibleProjects.has(row.projectId));
    return source ? { status: 'match', candidate: this.importOption(source) } : { status: 'blocked' };
  }

  async create(dto: CreateTempUserDto, actor: VendorManager) {
    await this.assertProjectAccess(actor, dto.projectId);
    const createdByUserId = actor.id;
    // 1. Validate work order
    const workOrder = await this.workOrderRepo.findOne({
      where: {
        id: dto.workOrderId,
        vendor: { id: dto.vendorId },
        projectId: dto.projectId,
      },
    });

    if (
      !workOrder ||
      (workOrder.status !== 'ACTIVE' && workOrder.status !== 'IN_PROGRESS')
    ) {
      throw new BadRequestException('Invalid/inactive Work Order');
    }
    const expiryDate = workOrder.orderValidityEnd || null;

    if (!expiryDate) {
      throw new BadRequestException(
        'Work order validity end date is required for temporary users',
      );
    }

    if (!(vendorValidityDeadline(expiryDate) > Date.now())) {
      throw new BadRequestException('Work order is expired');
    }

    // 2. Validate template
    const template = await this.templateRepo.findOneBy({
      id: dto.templateId,
      isActive: true,
    });
    if (!template)
      throw new BadRequestException('Template not found or inactive');

    const source = dto.sourceAssignmentId
      ? await this.assertAssignmentAccess(actor, dto.sourceAssignmentId, 'TEMP_USER.VIEW') : null;
    const mobile = dto.mobile.trim();
    if (!/^\+?[0-9(). -]{7,24}$/.test(mobile) || vendorPhoneKey(mobile).length < 7) {
      throw new BadRequestException('Enter a valid mobile number');
    }
    const { user, tempUser, generatedPassword } = await this.repo.manager.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(84119, hashtext($1))', [vendorPhoneKey(mobile)]);
      const accounts = manager.getRepository(User);
      const grants = manager.getRepository(TempUser);
      const matches = await this.matchingUsers(accounts, mobile);
      let user = matches[0];
      let generatedPassword: string | undefined;
      if (matches.length > 1 || (user && (!user.isTempUser || !user.isActive))) {
        throw new ConflictException('This phone number cannot be reused. Contact an administrator.');
      }
      if (user && await grants.existsBy({ userId: user.id, projectId: dto.projectId })) {
        throw new ConflictException('This vendor user is already assigned to this project. Manage the existing assignment.');
      }
      if (user && !source) {
        throw new ConflictException({ code: 'VENDOR_IMPORT_REQUIRED', message: 'This phone number already belongs to a vendor. Confirm the import to reuse the login.' });
      }
      if (source && (!user || source.userId !== user.id || source.projectId === dto.projectId)) {
        throw new BadRequestException('The selected assignment no longer matches this phone number');
      }
      if (!user) {
        generatedPassword = dto.password || randomBytes(9).toString('base64url');
        const passwordHash = await require('bcryptjs').hash(generatedPassword, 10);
        user = await accounts.save(accounts.create({
          username: mobile, displayName: dto.fullName, email: dto.email, phone: mobile,
          designation: dto.designation, passwordHash, isTempUser: true,
          isFirstLogin: !dto.password, isActive: true,
        }));
      }
      const tempUser = await grants.save(grants.create({
        userId: user.id, vendorId: dto.vendorId, workOrderId: dto.workOrderId,
        projectId: dto.projectId, tempRoleTemplateId: template.id,
        vendorApprovalRoleLevel: dto.vendorApprovalRoleLevel === 2 ? 2 : 1,
        expiryDate, status: dto.isActive === false ? 'SUSPENDED' : 'ACTIVE', createdById: createdByUserId,
      }));
      await this.ensureProjectTeamAssignment(
        dto.projectId, user.id, template.id, tempUser.vendorApprovalRoleLevel, createdByUserId, manager,
      );
      return { user, tempUser, generatedPassword };
    });

    if (source) {
      await this.auditService.log(createdByUserId, 'TEMP_USER', 'IMPORT_VENDOR_USER', tempUser.id, dto.projectId, {
        userId: user.id, sourceProjectId: source.projectId, sourceAssignmentId: source.id,
        templateId: template.id, workOrderId: dto.workOrderId,
      });
    }
    return { user: this.publicUser(user), tempUser, generatedPassword, imported: !!source };
  }

  async getTempUsersInProject(projectId: number) {
    const rows = await this.repo.find({
      where: { project: { id: projectId } as any },
      relations: ['user', 'vendor', 'workOrder', 'tempRoleTemplate'],
    });
    return rows.map((row) => ({ ...row, user: this.publicUser(row.user) }));
  }

  async suspend(id: number, reason: string, suspendedByUserId: number) {
    const tempUser = await this.repo.findOne({
      where: { id },
      relations: ['user', 'project'],
    });
    if (!tempUser) throw new NotFoundException('Temp user entry not found');

    tempUser.status = 'SUSPENDED';
    tempUser.suspendedAt = new Date();
    tempUser.suspendedById = suspendedByUserId;
    tempUser.suspensionReason = reason;

    await this.repo.save(tempUser);

    // Potentially revoke project access here, but guards check `status === ACTIVE`
    return tempUser;
  }

  async reactivate(id: number, reactivatedByUserId: number) {
    const tempUser = await this.repo.findOne({
      where: { id },
      relations: ['workOrder'],
    });
    if (!tempUser) throw new NotFoundException('Temp user entry not found');

    const workOrder = await this.workOrderRepo.findOne({
      where: {
        id: tempUser.workOrderId,
        projectId: tempUser.projectId,
        vendor: { id: tempUser.vendorId },
      },
    });
    if (
      !workOrder ||
      (workOrder.status !== 'ACTIVE' && workOrder.status !== 'IN_PROGRESS')
    ) {
      throw new BadRequestException('Work order is not active');
    }

    if (!workOrder.orderValidityEnd) {
      throw new BadRequestException(
        'Work order validity end date is required for temporary users',
      );
    }

    if (!(vendorValidityDeadline(workOrder.orderValidityEnd) > Date.now())) {
      throw new BadRequestException('Work order is already expired');
    }

    tempUser.status = 'ACTIVE';
    tempUser.suspendedAt = null as any;
    tempUser.suspendedById = null as any;
    tempUser.suspensionReason = null as any;
    tempUser.expiryDate = workOrder.orderValidityEnd;

    return this.repo.manager.transaction(async (manager) => {
      const saved = await manager.save(TempUser, tempUser);
      await this.ensureProjectTeamAssignment(
        saved.projectId, saved.userId, saved.tempRoleTemplateId,
        saved.vendorApprovalRoleLevel, reactivatedByUserId, manager,
      );
      return saved;
    });
  }

  async updateStatus(id: number, isActive: boolean, updatedByUserId: number) {
    if (isActive) return this.reactivate(id, updatedByUserId);
    return this.suspend(id, 'Project access deactivated', updatedByUserId);
  }

  async adminResetPassword(id: number, newPassword: string) {
    if (typeof newPassword !== 'string' || newPassword.trim().length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }
    const tempUser = await this.repo.findOne({
      where: { id },
      relations: ['user'],
    });
    if (!tempUser || !tempUser.user)
      throw new NotFoundException('User not found');

    const bcrypt = require('bcryptjs');
    const passwordHash = await bcrypt.hash(newPassword, 10);
    await this.repo.manager.transaction(async (manager) => {
      await manager.update(User, tempUser.userId, { passwordHash, isFirstLogin: false });
      await manager.update(AuthRefreshToken, { userId: tempUser.userId, revokedAt: IsNull() }, { revokedAt: new Date() });
    });
    return { success: true };
  }

  async updateVendorApprovalRoleLevel(
    id: number,
    vendorApprovalRoleLevel: number,
    updatedByUserId: number,
  ) {
    if (![1, 2].includes(Number(vendorApprovalRoleLevel))) {
      throw new BadRequestException(
        'Vendor approval role level must be either 1 or 2',
      );
    }
    const tempUser = await this.repo.findOne({
      where: { id },
      relations: ['user', 'project', 'tempRoleTemplate'],
    });
    if (!tempUser) throw new NotFoundException('Temp user entry not found');

    const previousLevel = tempUser.vendorApprovalRoleLevel || 1;
    tempUser.vendorApprovalRoleLevel = Number(vendorApprovalRoleLevel);
    await this.repo.manager.transaction(async (manager) => {
      await manager.save(TempUser, tempUser);
      await this.ensureProjectTeamAssignment(
        tempUser.projectId || tempUser.project?.id,
        tempUser.userId || tempUser.user?.id,
        tempUser.tempRoleTemplateId || tempUser.tempRoleTemplate?.id,
        tempUser.vendorApprovalRoleLevel, updatedByUserId, manager,
      );
    });
    await this.auditService.log(
      updatedByUserId,
      'TEMP_USER',
      'UPDATE_VENDOR_APPROVAL_ROLE',
      tempUser.id,
      tempUser.projectId || tempUser.project?.id,
      {
        userId: tempUser.userId || tempUser.user?.id,
        previousLevel,
        newLevel: tempUser.vendorApprovalRoleLevel,
      },
    );
    return this.repo.findOne({
      where: { id },
      relations: ['user', 'vendor', 'workOrder', 'tempRoleTemplate'],
    });
  }

  async updateRoleTemplate(
    id: number,
    tempRoleTemplateId: number,
    updatedByUserId: number,
  ) {
    if (!Number.isFinite(Number(tempRoleTemplateId))) {
      throw new BadRequestException('Valid role template is required');
    }

    const tempUser = await this.repo.findOne({
      where: { id },
      relations: ['user', 'project', 'tempRoleTemplate'],
    });
    if (!tempUser) throw new NotFoundException('Temp user entry not found');

    const template = await this.templateRepo.findOneBy({
      id: Number(tempRoleTemplateId),
      isActive: true,
    });
    if (!template) {
      throw new BadRequestException('Template not found or inactive');
    }

    const previousTemplateId =
      tempUser.tempRoleTemplateId || tempUser.tempRoleTemplate?.id || null;
    if (previousTemplateId === template.id) {
      return this.repo.findOne({
        where: { id },
        relations: ['user', 'vendor', 'workOrder', 'tempRoleTemplate'],
      });
    }
    tempUser.tempRoleTemplate = template;
    tempUser.tempRoleTemplateId = template.id;
    const saved = await this.repo.manager.transaction(async (manager) => {
      const row = await manager.save(TempUser, tempUser);
      await this.ensureProjectTeamAssignment(
        row.projectId || tempUser.project?.id, row.userId || tempUser.user?.id,
        template.id, row.vendorApprovalRoleLevel, updatedByUserId, manager,
      );
      return row;
    });

    await this.auditService.log(
      updatedByUserId,
      'TEMP_USER',
      'UPDATE_ROLE_TEMPLATE',
      saved.id,
      saved.projectId || tempUser.project?.id,
      {
        userId: saved.userId || tempUser.user?.id,
        previousTemplateId,
        newTemplateId: template.id,
      },
    );

    return this.repo.findOne({
      where: { id },
      relations: ['user', 'vendor', 'workOrder', 'tempRoleTemplate'],
    });
  }
}
