import { AuthService } from './auth.service';
import { AuthRefreshToken } from './entities/auth-refresh-token.entity';
import { User } from '../users/user.entity';

describe('Auth refresh sessions', () => {
  const refreshToken = 'ab'.repeat(32);

  function setup(rememberMe = true) {
    const user = { id: 1, isActive: true, isTempUser: false, roles: [], permissions: [] };
    const prior = {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3600_000),
      rememberMe,
      rotatedAt: null as Date | null,
    };
    const sessions = {
      findOneBy: jest.fn().mockResolvedValue(prior),
      insert: jest.fn(),
      update: jest.fn(),
    };
    const users = {
      findOne: jest.fn().mockResolvedValue(user),
      findOneOrFail: jest.fn().mockResolvedValue(user),
    };
    const manager = {
      getRepository: (entity) => {
        if (entity === AuthRefreshToken) return sessions;
        if (entity === User) return users;
        throw new Error('Unexpected repository');
      },
    };
    const assignmentService = { getUserAssignments: jest.fn().mockResolvedValue([]) };
    const settings = { getSettingBool: jest.fn() };
    const temporaryUsers = { find: jest.fn() };
    const service = new AuthService(
      {} as any, { sign: jest.fn().mockReturnValue('access-jwt') } as any,
      assignmentService as any, temporaryUsers as any,
      { manager: { transaction: (callback) => callback(manager) } } as any,
      settings as any, {} as any,
    );
    return { service, sessions, settings, prior, user, temporaryUsers };
  }

  it.each([[true, 2592000], [false, 86400]])(
    'rotates the token without OTP (rememberMe=%s)',
    async (rememberMe, expectedLifetime) => {
      const { service, sessions, settings } = setup(rememberMe);
      const result = await service.refresh(refreshToken);
      expect(result).toMatchObject({
        access_token: 'access-jwt', expires_in: 86400, refresh_expires_in: expectedLifetime,
      });
      expect(result.refresh_token).not.toBe(refreshToken);
      expect(sessions.insert.mock.calls[0][0].tokenHash).not.toBe(result.refresh_token);
      expect(sessions.update).toHaveBeenCalledWith(
        expect.any(String), expect.objectContaining({ rotatedAt: expect.any(Date) }),
      );
      expect(settings.getSettingBool).not.toHaveBeenCalled();
    },
  );

  it('revokes all refresh sessions when a rotated token is reused', async () => {
    const { service, sessions, prior } = setup();
    prior.rotatedAt = new Date();
    await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
    expect(sessions.update).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1 }), { revokedAt: expect.any(Date) },
    );
    expect(sessions.insert).not.toHaveBeenCalled();
  });

  it('rejects disabled users and expired tokens', async () => {
    const { service, user, prior, sessions } = setup();
    user.isActive = false;
    await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
    user.isActive = true;
    prior.expiresAt = new Date(0);
    await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
    expect(sessions.insert).not.toHaveBeenCalled();
  });

  it('caps temporary sessions at the earlier work-order deadline', async () => {
    const { service, user, temporaryUsers } = setup();
    user.isTempUser = true;
    temporaryUsers.find.mockResolvedValue([{
      id: 1, projectId: 10,
      status: 'ACTIVE',
      tempRoleTemplate: { isActive: true, allowedPermissions: [] },
      expiryDate: new Date(Date.now() + 7200_000),
      workOrder: { projectId: 10, status: 'ACTIVE', orderValidityEnd: new Date(Date.now() + 1800_000) },
    }]);
    const result = await service.refresh(refreshToken);
    expect(result.expires_in).toBeGreaterThan(0);
    expect(result.expires_in).toBeLessThanOrEqual(1800);
    expect(result.refresh_expires_in).toBe(result.expires_in);
    temporaryUsers.find.mockResolvedValue([]);
    await expect(service.refresh(refreshToken)).rejects.toMatchObject({ status: 401 });
  });
});
