import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TempUser } from '../temp-user/entities/temp-user.entity';
import { User } from '../users/user.entity';
import { activeVendorGrants, vendorGrantPermissions } from '../temp-user/vendor-project-access';
import { resolveVendorRequestProject } from '../temp-user/vendor-request-project';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @InjectRepository(TempUser)
    private readonly tempUserRepo: Repository<TempUser>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      passReqToCallback: true,
      secretOrKey: process.env.JWT_SECRET || 'supersecretkey',
    });
  }

  async validate(request: any, payload: any) {
    const isVendor = payload.isTempUser === true || (payload.isTempUser == null &&
      await this.tempUserRepo.existsBy({ userId: payload.sub }));
    if (isVendor) {
      const account = await this.tempUserRepo.manager.findOneBy(User, { id: payload.sub });
      if (!account?.isActive || !account.isTempUser) throw new UnauthorizedException();
      const grants = activeVendorGrants(await this.tempUserRepo.find({
        where: { userId: payload.sub },
        relations: ['workOrder', 'tempRoleTemplate'],
      }));
      if (!grants.length) throw new UnauthorizedException('TEMP_EXPIRED');
      const projectPermissions = Object.fromEntries(grants.map((grant) => [grant.projectId, vendorGrantPermissions(grant)]));
      request.vendorProjectId = await resolveVendorRequestProject(this.tempUserRepo.manager, request);
      const grant = grants.find((row) => row.projectId === request.vendorProjectId);
      return {
        id: payload.sub, username: account.username, displayName: account.displayName,
        designation: account.designation,
        roles: [], permissions: [...new Set(Object.values(projectPermissions).flat())],
        projectPermissions, project_ids: grants.map((grant) => grant.projectId),
        vendorProjects: Object.fromEntries(grants.map((grant) => [grant.projectId, {
          projectId: grant.projectId, vendorId: grant.vendorId, workOrderId: grant.workOrderId,
        }])),
        isTempUser: true, isFirstLogin: account.isFirstLogin,
        vendorContext: grant ? { projectId: grant.projectId, vendorId: grant.vendorId, workOrderId: grant.workOrderId } : null,
      };
    }

    return {
      id: payload.sub,
      username: payload.username,
      roles: payload.roles,
      permissions: payload.permissions,
      project_ids: payload.project_ids,
      isTempUser: false,
      isFirstLogin: payload.isFirstLogin === true,
      vendorContext: null,
    };
  }
}
