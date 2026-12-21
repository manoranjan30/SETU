import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FinishingService } from './finishing.service';
import { FinishingActivity, FinishingProgress, FinishingProgressHistory } from './finishing.entity';

describe('Finishing activity deletion', () => {
  const user = { id: 1, roles: ['Admin'] };
  function setup() {
    const manager = {
      query: jest.fn(),
      findOneBy: jest.fn().mockResolvedValue({ id: 12, projectId: 7, name: 'Painting' }),
      findBy: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValueOnce({ affected: 5 }).mockResolvedValueOnce({ affected: 3 }).mockResolvedValueOnce({ affected: 1 }),
    };
    const transaction = jest.fn(async (fn) => fn(manager));
    const service = new FinishingService({ transaction } as any, {} as any);
    const access = jest.spyOn(service as any, 'context').mockResolvedValue({ full: true });
    return { manager, transaction, service, access };
  }

  it('removes history and progress before the master within a project transaction', async () => {
    const { manager, transaction, service, access } = setup();
    await expect(service.deleteActivity(7, 12, user)).resolves.toEqual({
      id: 12, status: 'DELETED', deletedProgress: 3, deletedHistory: 5,
    });
    expect(access).toHaveBeenCalledWith(7, user, 'EXECUTION.FINISHING.MANAGE');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock($1, $2)', [640018, 7]);
    expect(manager.delete.mock.calls).toEqual([
      [FinishingProgressHistory, { projectId: 7, activityId: 12 }],
      [FinishingProgress, { projectId: 7, activityId: 12 }],
      [FinishingActivity, { projectId: 7, id: 12 }],
    ]);
  });

  it('refuses deletion without configuration access', async () => {
    const { manager, transaction, service, access } = setup();
    access.mockRejectedValue(new ForbiddenException());
    await expect(service.deleteActivity(7, 12, user)).rejects.toThrow(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it('does not delete an activity belonging to another project', async () => {
    const { manager, service } = setup();
    manager.findOneBy.mockResolvedValue(null);
    await expect(service.deleteActivity(7, 12, user)).rejects.toThrow(NotFoundException);
    expect(manager.findOneBy).toHaveBeenCalledWith(FinishingActivity, { projectId: 7, id: 12 });
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it('protects dependent activities, including archived ones', async () => {
    const { manager, service } = setup();
    manager.findBy.mockResolvedValue([{ name: 'Final coat', active: false }]);
    await expect(service.deleteActivity(7, 12, user)).rejects.toThrow(BadRequestException);
    expect(manager.delete).not.toHaveBeenCalled();
  });
});
