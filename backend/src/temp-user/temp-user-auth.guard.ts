import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';

@Injectable()
export class TempUserAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const user = req.user;

    // Fast fail if not a temp user
    if (!user || user.isTempUser !== true) return true;

    if (!user.vendorContext) throw new ForbiddenException('No active vendor access for this project');
    req.vendorContext = user.vendorContext;

    return true;
  }
}
