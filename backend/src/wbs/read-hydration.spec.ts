import dataSource from '../data-source';
import { CpmService } from './cpm.service';
import { ActivityRelationship } from './entities/activity-relationship.entity';
import { WorkDocService } from '../workdoc/workdoc.service';
import { WorkOrderItem } from '../workdoc/entities/work-order-item.entity';

describe('Optimized read queries with real TypeORM hydration', () => {
  beforeAll(async () => {
    // Metadata and SQL generation only: no database connection is established.
    await (dataSource as any).buildMetadatas();
  });

  it('keeps distinct relationship IDs and resolves both endpoints', async () => {
    const rows = [
      { rel_id: 51, rel_projectId: 7, rel_relationshipType: 'FS', rel_lagDays: '0.00', predecessor_id: 1, successor_id: 2 },
      { rel_id: 52, rel_projectId: 7, rel_relationshipType: 'SS', rel_lagDays: '1.00', predecessor_id: 2, successor_id: 3 },
    ];
    const runner = dataSource.createQueryRunner();
    const query = jest.spyOn(runner, 'query').mockResolvedValue({ records: rows });
    const activities = [1, 2, 3].map(id => ({ id, activityCode: String(id), wbsNode: { id: 4 }, schedule: null }));
    const manager = {
      find: jest.fn().mockResolvedValue(activities),
      getRepository: () => ({
        createQueryBuilder: (alias: string) => runner.manager.getRepository(ActivityRelationship).createQueryBuilder(alias),
      }),
    };
    const service = Object.create(CpmService.prototype) as CpmService;
    (service as any).dataSource = { transaction: (_isolation, fn) => fn(manager) };
    const result = await service.getProjectSchedule(7);
    expect(result.relationships.map(r => [r.id, r.predecessor.id, r.successor.id])).toEqual([[51, 1, 2], [52, 2, 3]]);
    expect(query.mock.calls[0][0]).toContain('AS "rel_id"');
    expect(query.mock.calls[0][0]).not.toContain('AS "edge_id"');
  });

  it('keeps every work-order item ID and groups by its actual parent', async () => {
    const rows = [
      { item_id: 21, item_description: 'Concrete', parent_wo_id: 1 },
      { item_id: 22, item_description: 'Steel', parent_wo_id: 1 },
      { item_id: 23, item_description: 'Formwork', parent_wo_id: 2 },
    ];
    const runner = dataSource.createQueryRunner();
    const query = jest.spyOn(runner, 'query').mockResolvedValue({ records: rows });
    const manager = {
      find: jest.fn().mockResolvedValue([{ id: 1 }, { id: 2 }]),
      getRepository: () => ({
        createQueryBuilder: (alias: string) => runner.manager.getRepository(WorkOrderItem).createQueryBuilder(alias),
      }),
    };
    const service = Object.create(WorkDocService.prototype) as WorkDocService;
    (service as any).dataSource = { transaction: (_isolation, fn) => fn(manager) };
    const orders = await service.getProjectWorkOrders(7);
    expect(orders.map(wo => wo.items.map(item => item.id))).toEqual([[21, 22], [23]]);
    expect(JSON.parse(JSON.stringify(orders[0].items[0]))).not.toHaveProperty('workOrder');
    expect(query.mock.calls[0][0]).toContain('AS "item_id"');
    expect(query.mock.calls[0][0]).not.toContain('AS "child_item_id"');
  });
});
