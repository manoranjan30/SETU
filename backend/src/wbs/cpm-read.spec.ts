import { CpmService } from './cpm.service';
import { Activity } from './entities/activity.entity';
import { ActivityRelationship } from './entities/activity-relationship.entity';

describe('Schedule read payload', () => {
  it('preserves nested activity fields, null links and out-of-project endpoints without repeating the activity query', async () => {
    const root = { id: 1, projectId: 7, activityName: 'Wall', schedule: { id: 10 }, wbsNode: { id: 20 } };
    const external = { id: 9, projectId: 8, activityName: 'External' };
    const edge = { id: 50, projectId: 7, lagDays: '0.00' };
    const query = { leftJoin: jest.fn().mockReturnThis(), addSelect: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(),
      getRawAndEntities: jest.fn().mockResolvedValue({ entities: [edge], raw: [{ edge_id: 50, predecessor_id: 1, successor_id: 9 }] }) };
    const manager = { find: jest.fn().mockResolvedValueOnce([root]).mockResolvedValueOnce([external]),
      getRepository: jest.fn().mockReturnValue({ createQueryBuilder: () => query }) };
    const service = Object.create(CpmService.prototype) as CpmService;
    (service as any).dataSource = { transaction: jest.fn((_isolation, fn) => fn(manager)) };
    expect(await service.getProjectSchedule(7)).toEqual({
      activities: [root], relationships: [{ ...edge, predecessor: { id: 1, projectId: 7, activityName: 'Wall' }, successor: external }],
    });
    expect(manager.find).toHaveBeenCalledTimes(2);
    expect(manager.find.mock.calls[0][0]).toBe(Activity);
    expect(manager.getRepository).toHaveBeenCalledWith(ActivityRelationship);
  });
});
