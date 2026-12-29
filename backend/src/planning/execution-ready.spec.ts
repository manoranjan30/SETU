import { PlanningService } from './planning.service';
import { PlanningController } from './planning.controller';
import express from 'express';
import request from 'supertest';

describe('Execution-ready bulk downloads', () => {
  it('groups seeded activity and plan rows like individual reads, without sibling leakage', async () => {
    const service = Object.create(PlanningService.prototype) as PlanningService;
    const tree = jest.fn().mockResolvedValue([
      { id: 7, parentId: null }, { id: 8, parentId: 7 },
      { id: 11, parentId: 8 }, { id: 12, parentId: 8 }, { id: 13, parentId: 8 },
    ]);
    const base = { activity_id: 1, activity_projectId: 7, plan_owner: 1, boqItem_id: 4,
      plan_plannedQuantity: '10', boqItem_description: 'Concrete' };
    const rows = [
      { ...base, plan_id: 21, plan_executionEpsNodeId: 11, boqItem_epsNodeId: 12 },
      { ...base, plan_id: 22, boqItem_epsNodeId: 12 },
      { ...base, plan_id: 23, measurement_location: 11, meas_elementName: 'Slab' },
      ...[8, 11, 12].map((node, i) => ({ ...base, activity_id: 2, activity_projectId: 11,
        activity_masterActivityId: 1, master_project: 7, plan_id: 30 + i, plan_executionEpsNodeId: node })),
      { activity_id: 3, activity_projectId: 12 },
    ];
    const query = (read: () => any[]) => {
      const q: any = { getRawMany: jest.fn(read) };
      for (const key of ['leftJoin', 'where', 'andWhere', 'select', 'addSelect', 'groupBy', 'addGroupBy'])
        q[key] = jest.fn().mockReturnValue(q);
      return q;
    };
    const activities = query(() => {
      const { ancestors } = activities.leftJoin.mock.calls.at(-8)[3];
      const ids = activities.where.mock.calls.at(-1)[0];
      const filter = { where: jest.fn().mockReturnThis(), orWhere: jest.fn().mockReturnThis() };
      ids.whereFactory(filter);
      const leaves = filter.where.mock.calls[0][1].ids;
      return rows.filter((r: any) => [r.activity_projectId, r.plan_executionEpsNodeId,
        r.boqItem_epsNodeId, r.measurement_location].some(id => leaves.includes(id)) &&
        (!r.activity_masterActivityId || (leaves.includes(r.activity_projectId) && ancestors.includes(r.plan_executionEpsNodeId))));
    });
    const quantities = query(() => [{ planId: 21, status: 'APPROVED', qty: '2' }]);
    Object.assign(service, {
      activityRepo: { manager: { query: tree }, createQueryBuilder: () => activities },
      executionEntryRepo: { createQueryBuilder: () => quantities },
    });
    const nodes = await service.executionReadyByNode(7);
    expect(tree).toHaveBeenCalledTimes(1);
    expect(activities.getRawMany).toHaveBeenCalledTimes(1);
    expect(quantities.getRawMany).toHaveBeenCalledTimes(1);
    expect(nodes.map(n => n.epsNodeId)).toEqual([11, 12]);
    expect(nodes[0].activities[1].plans.map(p => p.planId)).toEqual([30, 31]);
    for (const node of nodes) {
      const single = await service.findActivitiesWithBoq(7, node.epsNodeId);
      expect(node.activities).toEqual(single.map(a => ({ ...a, epsNodeId: node.epsNodeId })));
    }
    expect(await service.executionReadyByNode(7, [12])).toEqual([nodes[1]]);
    await expect(service.executionReadyByNode(7, [99])).rejects.toThrow();
  });

  it('returns gzip and a stable conditional response until the work changes', async () => {
    const nodes = [{ epsNodeId: 11, activities: [{ id: 1, activityName: 'A'.repeat(1500) }] }];
    const controller = Object.create(PlanningController.prototype);
    controller.planningService = { executionReadyByNode: async () => nodes };
    const app = express();
    app.get('/', (_req, res, next) => controller.getExecutionReadyByNode(7, undefined, res).catch(next));
    const first = await request(app).get('/').set('Accept-Encoding', 'gzip').expect(200);
    expect(first.headers['content-encoding']).toBe('gzip');
    expect(first.body.nodes).toEqual(nodes);
    const tag = first.headers.etag;
    await request(app).get('/').set('If-None-Match', tag).expect(304);
    nodes[0].activities[0].id = 2;
    await request(app).get('/').set('If-None-Match', tag).expect(200);
  });
});
