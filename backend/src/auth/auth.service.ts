import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { UsersService } from '../users/users.service';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomInt } from 'crypto';
import { expandPermissions } from './permission-config';
import { ProjectAssignmentService } from '../projects/project-assignment.service';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { TempUser } from '../temp-user/entities/temp-user.entity';
import { Role } from '../roles/role.entity';
import { AuthOtpChallenge } from './entities/auth-otp-challenge.entity';
import { SystemSettingsService } from '../common/system-settings.service';
import { EmailDeliveryService } from './email-delivery.service';
import { AuthRefreshToken } from './entities/auth-refresh-token.entity';
import { User } from '../users/user.entity';

const DAY_SECONDS = 86400;
const VALIDATED_PASSWORD = Symbol('validated password hash');

@Injectable()
export class AuthService {
  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private assignmentService: ProjectAssignmentService,
    @InjectRepository(TempUser)
    private readonly tempUserRepo: Repository<TempUser>,
    @InjectRepository(Role)
    private readonly roleRepo: Repository<Role>,
    @InjectRepository(AuthOtpChallenge)
    private readonly otpRepo: Repository<AuthOtpChallenge>,
    private readonly settingsService: SystemSettingsService,
    private readonly emailDeliveryService: EmailDeliveryService,
  ) {}

  async validateUser(username: string, pass: string): Promise<any> {
    const user = await this.usersService.findOne(username);

    if (!user) {
      return null;
    }

    if (!user.isActive) {
      throw new UnauthorizedException('User account is deactivated');
    }

    const isMatch = await bcrypt.compare(pass, user.passwordHash);

    if (isMatch) {
      const { passwordHash, ...result } = user;
      return { ...result, [VALIDATED_PASSWORD]: passwordHash };
    }

    return null;
  }

  private isAdminUser(user: any) {
    return (
      user?.username === 'admin' ||
      user?.roles?.some?.((role: any) => role?.name === 'Admin') ||
      user?.roles?.includes?.('Admin')
    );
  }

  private maskEmail(email: string) {
    const [name, domain] = email.split('@');
    if (!domain) return 'configured email';
    const visible = name.slice(0, 2);
    return `${visible}${'*'.repeat(Math.max(2, name.length - 2))}@${domain}`;
  }

  async login(
    user: any,
    requestMeta?: { ipAddress?: string | null; userAgent?: string | null },
    rememberMe = false,
  ) {
    const otpEnabled = await this.settingsService.getSettingBool(
      'AUTH_EMAIL_OTP_ENABLED',
    );
    const requireOtp = otpEnabled && !this.isAdminUser(user);
    if (requireOtp) return this.createEmailOtpChallenge(user, requestMeta, rememberMe);
    return this.otpRepo.manager.transaction(async (manager) => {
      const current = await this.lockUser(manager, user.id);
      if (!current?.isActive || current.passwordHash !== user[VALIDATED_PASSWORD]) {
        throw new UnauthorizedException('Please log in again');
      }
      return this.issueSession(manager, current, rememberMe);
    });
  }

  private async createEmailOtpChallenge(
    user: any,
    requestMeta?: { ipAddress?: string | null; userAgent?: string | null },
    rememberMe = false,
  ) {
    const email = String(user.email || '').trim();
    if (!email) {
      throw new BadRequestException(
        'Email OTP is enabled but this user does not have an email address. Contact admin.',
      );
    }

    const ttlMinutes = Math.max(
      1,
      Math.min(
        15,
        Number((await this.settingsService.getSetting('AUTH_EMAIL_OTP_TTL_MINUTES')) || 5),
      ),
    );
    const otp = String(randomInt(0, 1000000)).padStart(6, '0');
    const otpHash = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

    const challenge = await this.otpRepo.manager.transaction(async (manager) => {
      const current = await this.lockUser(manager, user.id);
      if (!current?.isActive || current.passwordHash !== user[VALIDATED_PASSWORD]) {
        throw new UnauthorizedException('Please log in again');
      }
      const challenges = manager.getRepository(AuthOtpChallenge);
      return challenges.save(challenges.create({
        userId: user.id,
        deliveryChannel: 'EMAIL',
        destination: email,
        otpHash,
        expiresAt,
        consumedAt: null,
        attemptCount: 0,
        rememberMe,
        requestIp: requestMeta?.ipAddress || null,
        userAgent: requestMeta?.userAgent || null,
      }));
    });

    await this.emailDeliveryService.sendLoginOtp(email, otp, ttlMinutes);

    return {
      otpRequired: true,
      challengeId: challenge.id,
      deliveryChannel: 'EMAIL',
      destinationMasked: this.maskEmail(email),
      expiresAt,
      expiresInSeconds: ttlMinutes * 60,
    };
  }

  async verifyEmailOtp(challengeId: string, otp: string) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(challengeId)) {
      throw new UnauthorizedException('Invalid or already used OTP challenge.');
    }
    const result = await this.otpRepo.manager.transaction(async (manager) => {
      const challenges = manager.getRepository(AuthOtpChallenge);
      const candidate = await challenges.findOneBy({ id: challengeId });
      if (!candidate) throw new UnauthorizedException('Invalid OTP challenge.');
      const user = await this.lockUser(manager, candidate.userId);
      const challenge = await challenges.findOneBy({ id: challengeId });
      if (!user?.isActive || !challenge || challenge.consumedAt) {
        throw new UnauthorizedException('Invalid or already used OTP challenge.');
      }
      if (Date.now() >= challenge.expiresAt.getTime()) {
        throw new UnauthorizedException('OTP expired. Please login again.');
      }
      if (challenge.attemptCount >= 5) {
        throw new UnauthorizedException('Too many OTP attempts. Please login again.');
      }
      const matches = await bcrypt.compare(otp.trim(), challenge.otpHash);
      await challenges.update(challengeId, {
        attemptCount: challenge.attemptCount + 1,
        ...(matches ? { consumedAt: new Date() } : {}),
      });
      return matches ? this.issueSession(manager, user, challenge.rememberMe) : null;
    });
    if (!result) throw new UnauthorizedException('Invalid OTP.');
    return result;
  }

  private lockUser(manager: EntityManager, id: number) {
    return manager.getRepository(User).findOne({
      where: { id },
      lock: { mode: 'for_no_key_update' },
    });
  }

  private tokenHash(token: unknown) {
    return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)
      ? createHash('sha256').update(token).digest('hex')
      : null;
  }

  async refresh(token: unknown) {
    const tokenHash = this.tokenHash(token);
    if (!tokenHash) throw new UnauthorizedException('Invalid refresh token');
    const result = await this.otpRepo.manager.transaction(async (manager) => {
      const sessions = manager.getRepository(AuthRefreshToken);
      const candidate = await sessions.findOneBy({ tokenHash });
      if (!candidate) return null;
      const user = await this.lockUser(manager, candidate.userId);
      if (!user?.isActive) return null;
      const session = await sessions.findOneBy({ tokenHash });
      const now = new Date();
      if (!session || session.expiresAt <= now) return null;
      if (session.rotatedAt) {
        await sessions.update({ userId: user.id, revokedAt: IsNull() }, { revokedAt: now });
        return null;
      }
      if (session.revokedAt) return null;
      const next = await this.issueSession(manager, user, session.rememberMe);
      await sessions.update(tokenHash, { revokedAt: now, rotatedAt: now });
      return next;
    });
    if (!result) throw new UnauthorizedException('Refresh token invalid or expired');
    return result;
  }

  async logout(token: unknown) {
    const tokenHash = this.tokenHash(token);
    if (!tokenHash) return;
    await this.otpRepo.manager.transaction(async (manager) => {
      const sessions = manager.getRepository(AuthRefreshToken);
      const candidate = await sessions.findOneBy({ tokenHash });
      if (!candidate || !(await this.lockUser(manager, candidate.userId))) return;
      await sessions.update({ tokenHash, revokedAt: IsNull() }, { revokedAt: new Date() });
    });
  }

  private async issueSession(manager: EntityManager, account: User, rememberMe: boolean) {
    const user = await manager.getRepository(User).findOneOrFail({
      where: { id: account.id },
      relations: ['roles', 'roles.permissions', 'permissions'],
    });
    const tempUser = user.isTempUser
      ? await this.tempUserRepo.findOne({
          where: { user: { id: user.id } },
          relations: ['tempRoleTemplate', 'workOrder'],
          order: { id: 'DESC' },
        })
      : null;
    const response = await this.issueLoginToken(user, tempUser, rememberMe);
    const token = randomBytes(32).toString('hex');
    await manager.getRepository(AuthRefreshToken).insert({
      tokenHash: this.tokenHash(token)!,
      userId: user.id,
      rememberMe,
      expiresAt: new Date(Date.now() + response.refresh_expires_in * 1000),
    });
    return { ...response, refresh_token: token };
  }

  private async issueLoginToken(user: User, activeTempUser: TempUser | null, rememberMe: boolean) {
    let accessSeconds = DAY_SECONDS;
    let refreshSeconds = (rememberMe ? 30 : 1) * DAY_SECONDS;
    if (user.isTempUser) {
      const workOrder = activeTempUser?.workOrder;
      const remainingSeconds = Math.floor((Math.min(
        activeTempUser?.expiryDate ? new Date(activeTempUser.expiryDate).getTime() : NaN,
        workOrder?.orderValidityEnd ? new Date(workOrder.orderValidityEnd).getTime() : NaN,
      ) - Date.now()) / 1000);
      if (activeTempUser?.status !== 'ACTIVE' ||
          !workOrder || !['ACTIVE', 'IN_PROGRESS'].includes(workOrder.status) ||
          !Number.isFinite(remainingSeconds) || remainingSeconds <= 0) {
        throw new UnauthorizedException('TEMP_EXPIRED');
      }
      accessSeconds = Math.min(8 * 3600, remainingSeconds);
      refreshSeconds = Math.min(refreshSeconds, remainingSeconds);
    }
    // Flatten permissions from all roles
    const rawPermissions = new Set<string>();
    if (user.permissions) {
      user.permissions.forEach((permission) =>
        rawPermissions.add(permission.permissionCode),
      );
    }
    if (user.roles) {
      user.roles.forEach((role) => {
        if (role.permissions) {
          role.permissions.forEach((p) => rawPermissions.add(p.permissionCode));
        }
      });
    }

    // Fetch Project Assignments to add Project-specific permissions and Project IDs
    let assignments = await this.assignmentService.getUserAssignments(
      user.id,
    );
    let assignedProjectIds = assignments.map((a) => a.project?.id);

    // Merge project-specific role permissions into the raw permissions set
    assignments.forEach((assignment) => {
      assignment.roles?.forEach((role) => {
        role.permissions?.forEach((p) => rawPermissions.add(p.permissionCode));
      });
    });

    if (user.isTempUser) {
      if (activeTempUser && assignedProjectIds.length === 0) {
        await this.ensureTempUserProjectAssignment(activeTempUser);
        assignments = await this.assignmentService.getUserAssignments(user.id);
        assignedProjectIds = assignments.map((a) => a.project?.id);

        assignments.forEach((assignment) => {
          assignment.roles?.forEach((role) => {
            role.permissions?.forEach((p) => rawPermissions.add(p.permissionCode));
          });
        });
      }

      if (activeTempUser?.tempRoleTemplate?.allowedPermissions?.length) {
        this.expandTempPermissions(
          activeTempUser.tempRoleTemplate.allowedPermissions,
        ).forEach((code) => rawPermissions.add(code));
      }
    }

    // Expand permissions to include implied dependencies
    const permissions = expandPermissions(Array.from(rawPermissions));

    const payload = {
      username: user.username,
      sub: user.id,
      roles: user.roles?.map((r: any) => r.name),
      permissions: permissions,
      project_ids: assignedProjectIds,
      isTempUser: user.isTempUser,
      isFirstLogin: user.isFirstLogin,
    };

    return {
      access_token: this.jwtService.sign(payload, { expiresIn: accessSeconds }),
      expires_in: accessSeconds,
      refresh_expires_in: refreshSeconds,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        designation: user.designation,
        roles: payload.roles,
        permissions: payload.permissions,
        project_ids: assignedProjectIds,
        isTempUser: user.isTempUser,
        isFirstLogin: user.isFirstLogin,
      },
    };
  }

  private expandTempPermissions(permissionCodes: string[]) {
    const expanded = new Set<string>(permissionCodes);

    expanded.add('EPS.NODE.READ');

    const hasQualityAccess = Array.from(expanded).some((code) =>
      code.startsWith('QUALITY.'),
    );
    if (hasQualityAccess) {
      expanded.add('QUALITY.DASHBOARD.READ');
    }

    if (
      expanded.has('QUALITY.INSPECTION.RAISE') ||
      expanded.has('QUALITY.INSPECTION.READ') ||
      expanded.has('QUALITY.INSPECTION.APPROVE') ||
      expanded.has('QUALITY.OBSERVATION.CREATE') ||
      expanded.has('QUALITY.OBSERVATION.RESOLVE')
    ) {
      expanded.add('QUALITY.ACTIVITYLIST.READ');
      expanded.add('QUALITY.ACTIVITY.READ');
    }

    if (expanded.has('QUALITY.INSPECTION.APPROVE')) {
      expanded.add('QUALITY.INSPECTION.STAGE_APPROVE');
      expanded.add('QUALITY.INSPECTION.FINAL_APPROVE');
    }

    if (
      expanded.has('EXECUTION.ENTRY.CREATE') ||
      expanded.has('EXECUTION.ENTRY.UPDATE')
    ) {
      expanded.add('EXECUTION.ENTRY.READ');
    }

    return Array.from(expanded);
  }

  private async ensureTempUserProjectAssignment(tempUser: TempUser) {
    if (!tempUser.projectId || !tempUser.userId || !tempUser.tempRoleTemplateId) {
      return;
    }

    const roleName = `TEMP_ROLE_${tempUser.tempRoleTemplateId}`;
    let role = await this.roleRepo.findOneBy({ name: roleName });
    if (!role) {
      role = this.roleRepo.create({
        name: roleName,
        description: 'Auto-generated fallback',
      });
      role = await this.roleRepo.save(role);
    }

    await this.assignmentService.assignUser(tempUser.projectId, tempUser.userId, [
      role.id,
    ]);
  }
}
