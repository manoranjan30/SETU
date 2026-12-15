import { TempUserService, vendorPhoneKey } from './temp-user.service';
import { User } from '../users/user.entity';

describe('Vendor import', () => {
  const account = { id: 9, username: '+919876543210', phone: '+919876543210', displayName: 'Vendor Engineer', isTempUser: true, isActive: true };
  const dto = { projectId: 2, vendorId: 12, workOrderId: 31, templateId: 5, fullName: 'Vendor Engineer', mobile: '98765 43210', vendorApprovalRoleLevel: 2 };
  const actor = { id: 1, roles: ['Admin'] };

  function setup() {
    const users = { create: jest.fn(), save: jest.fn() };
    const grantRepo = { existsBy: jest.fn().mockResolvedValue(false), create: jest.fn((data) => data), save: jest.fn(async (data) => ({ ...data, id: 44 })) };
    const manager = { query: jest.fn(), getRepository: (entity: unknown) => entity === User ? users : grantRepo };
    const mocks = {
      assertProjectAccess: jest.fn(),
      assertAssignmentAccess: jest.fn().mockResolvedValue({ id: 3, userId: 9, projectId: 1 }),
      matchingUsers: jest.fn().mockResolvedValue([account]),
      ensureProjectTeamAssignment: jest.fn(),
      auditService: { log: jest.fn() },
      templateRepo: { findOneBy: jest.fn().mockResolvedValue({ id: 5 }) },
      workOrderRepo: { findOne: jest.fn().mockResolvedValue({ status: 'ACTIVE', orderValidityEnd: new Date(Date.now() + 86400_000) }) },
      repo: { manager: { transaction: (run: Function) => run(manager) } },
    };
    return { service: Object.assign(Object.create(TempUserService.prototype), mocks) as TempUserService, mocks, users, grantRepo, manager };
  }

  it('normalizes Indian phone formats without stripping other country codes', () => {
    expect(vendorPhoneKey('0091 98765-43210')).toBe(vendorPhoneKey('(98765) 43210'));
    expect(vendorPhoneKey('+44 9876543210')).not.toBe(vendorPhoneKey('9876543210'));
  });

  it('requires explicit confirmation rather than changing a matched account', async () => {
    const { service, grantRepo, users } = setup();
    await expect(service.create(dto, actor)).rejects.toMatchObject({ response: { code: 'VENDOR_IMPORT_REQUIRED' } });
    expect(users.save).not.toHaveBeenCalled();
    expect(grantRepo.save).not.toHaveBeenCalled();
  });

  it('preserves the login and creates only the destination assignment', async () => {
    const { service, users, grantRepo, mocks, manager } = setup();
    const response = await service.create({ ...dto, sourceAssignmentId: 3, password: 'ignored' }, actor);
    expect(response).toMatchObject({ imported: true, user: { id: account.id } });
    expect(response.generatedPassword).toBeUndefined();
    expect(users.save).not.toHaveBeenCalled();
    expect(grantRepo.save).toHaveBeenCalledWith(expect.objectContaining({ userId: 9, projectId: 2, workOrderId: 31, tempRoleTemplateId: 5, vendorApprovalRoleLevel: 2 }));
    expect(mocks.ensureProjectTeamAssignment).toHaveBeenCalledWith(2, 9, 5, 2, actor.id, manager);
    expect(mocks.auditService.log).toHaveBeenCalledWith(1, 'TEMP_USER', 'IMPORT_VENDOR_USER', 44, 2, expect.objectContaining({ sourceProjectId: 1 }));
  });

  it('does not create a duplicate project assignment or import a different account', async () => {
    const { service, grantRepo, mocks } = setup();
    grantRepo.existsBy.mockResolvedValue(true);
    await expect(service.create({ ...dto, sourceAssignmentId: 3 }, actor)).rejects.toMatchObject({ status: 409 });
    grantRepo.existsBy.mockResolvedValue(false);
    mocks.assertAssignmentAccess.mockResolvedValue({ id: 3, userId: 99, projectId: 1 });
    await expect(service.create({ ...dto, sourceAssignmentId: 3 }, actor)).rejects.toMatchObject({ status: 400 });
    expect(grantRepo.save).not.toHaveBeenCalled();
  });
});
