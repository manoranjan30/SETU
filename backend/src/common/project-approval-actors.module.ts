import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserProjectAssignment } from '../projects/entities/user-project-assignment.entity';
import { Role } from '../roles/role.entity';
import { TempUser } from '../temp-user/entities/temp-user.entity';
import { TempRoleTemplate } from '../temp-user/entities/temp-role-template.entity';
import { ProjectApprovalActorsService } from './project-approval-actors.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      UserProjectAssignment,
      Role,
      TempUser,
      TempRoleTemplate,
    ]),
  ],
  providers: [ProjectApprovalActorsService],
  exports: [ProjectApprovalActorsService],
})
export class ProjectApprovalActorsModule {}
