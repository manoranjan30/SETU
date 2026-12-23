import { WorkDocService } from './workdoc.service';

describe('Work order read hierarchy', () => {
  it('preserves vendor and complete items without adding parent object fields', async () => {
    const item = { id: 21, allocatedQty: '3.000' };
    const query = { innerJoin: jest.fn().mockReturnThis(), addSelect: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(),
      getRawAndEntities: jest.fn().mockResolvedValue({ entities: [item], raw: [{ child_item_id: 21, parent_wo_id: 1 }] }) };
    const manager = { find: jest.fn().mockResolvedValue([{ id: 1, vendor: { id: 7 } }, { id: 2, vendor: null }]),
      getRepository: () => ({ createQueryBuilder: () => query }) };
    const service = Object.create(WorkDocService.prototype) as WorkDocService;
    (service as any).dataSource = { transaction: (_isolation, fn) => fn(manager) };
    expect(await service.getProjectWorkOrders(7)).toEqual([{ id: 1, vendor: { id: 7 }, items: [item] }, { id: 2, vendor: null, items: [] }]);
  });
});
