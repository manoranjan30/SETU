import { WorkDocService } from './workdoc.service';
import { AssignmentStatus, ProjectScopeType } from '../projects/entities/user-project-assignment.entity';

describe('WO mapper project scope', () => {
  it.each([
    { roles: ['Admin'], full: false, vendor: false, expanded: true },
    { roles: [], full: true, vendor: false, expanded: true },
    { roles: [], full: false, vendor: false, expanded: false },
    { roles: [], full: true, vendor: true, expanded: false },
  ])('limits visible plans for $roles full=$full vendor=$vendor', async ({ roles, full, vendor, expanded }) => {
    const service = Object.create(WorkDocService.prototype) as WorkDocService;
    const manager = {
      existsBy: jest.fn().mockResolvedValue(full),
      query: jest.fn().mockResolvedValue([{ id: 7 }, { id: 11 }]),
    };
    const items = [1, 2, 3].map(id => ({ id, workOrder: { id: 42 }, nodeType: 'MEASUREMENT' }));
    const builder = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(items),
    };
    const plans = [
      { projectId: 7, workOrderId: 42, workOrderItemId: 1, activityId: 10 },
      { projectId: 11, workOrderId: 42, workOrderItemId: 2, activityId: 20 },
      { projectId: 99, workOrderId: 42, workOrderItemId: 3, activityId: 30 },
      { projectId: 7, workOrderId: 43, workOrderItemId: 3, activityId: 40 },
    ];
    const find = jest.fn(async ({ where }) => plans.filter(p =>
      where.projectId.value.includes(p.projectId) && where.workOrderId.value.includes(p.workOrderId)));
    Object.assign(service, {
      dataSource: { manager },
      woItemRepo: { createQueryBuilder: () => builder },
      planRepo: { find },
    });
    const result = await service.getWoItemsForMapper(7, { id: 5, roles, isTempUser: vendor });
    expect(result[0].workOrders[0].boqItems[0].directWoItems.map(i => i.mappingStatus))
      .toEqual(['MAPPED', expanded ? 'MAPPED' : 'UNMAPPED', 'UNMAPPED']);
    expect(manager.query).toHaveBeenCalledTimes(expanded ? 1 : 0);
    if (roles.length === 0 && !vendor) {
      expect(manager.existsBy).toHaveBeenCalledWith(expect.anything(), {
        project: { id: 7 }, user: { id: 5 }, status: AssignmentStatus.ACTIVE, scopeType: ProjectScopeType.FULL,
      });
    }
  });
});

describe('Work order read hierarchy', () => {
  it('preserves vendor and complete items without adding parent object fields', async () => {
    const item = { id: 21, allocatedQty: '3.000' };
    const query = { innerJoin: jest.fn().mockReturnThis(), addSelect: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(),
      getRawAndEntities: jest.fn().mockResolvedValue({ entities: [item], raw: [{ item_id: 21, parent_wo_id: 1 }] }) };
    const manager = { find: jest.fn().mockResolvedValue([{ id: 1, vendor: { id: 7 } }, { id: 2, vendor: null }]),
      getRepository: () => ({ createQueryBuilder: () => query }) };
    const service = Object.create(WorkDocService.prototype) as WorkDocService;
    (service as any).dataSource = { transaction: (_isolation, fn) => fn(manager) };
    expect(await service.getProjectWorkOrders(7)).toEqual([{ id: 1, vendor: { id: 7 }, items: [item] }, { id: 2, vendor: null, items: [] }]);
  });
});
