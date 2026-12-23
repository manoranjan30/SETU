import { PlanningService } from './planning.service';
import { BoqActivityPlan } from './entities/boq-activity-plan.entity';
import { BoqItem } from '../boq/entities/boq-item.entity';
import { Activity } from '../wbs/entities/activity.entity';

describe('Planning matrix read', () => {
  it('keeps full mappings and missing relations, fetching shared entities once', async () => {
    const plans = [
      { id: 1, boqItemId: 8, activityId: 9, plannedQuantity: '2.000' },
      { id: 2, boqItemId: 8, activityId: 9, plannedQuantity: '3.000' },
      { id: 3, boqItemId: null, activityId: 10 },
    ];
    const item = { id: 8, description: 'Concrete' };
    const activity = { id: 9, activityName: 'Pour' };
    const manager = { find: jest.fn().mockResolvedValueOnce(plans).mockResolvedValueOnce([item]).mockResolvedValueOnce([activity]) };
    const service = Object.create(PlanningService.prototype) as PlanningService;
    (service as any).planRepo = { manager: { transaction: (_isolation, fn) => fn(manager) } };
    expect(await service.getProjectPlanningMatrix(7)).toEqual([
      { ...plans[0], boqItem: item, activity },
      { ...plans[1], boqItem: item, activity },
      { ...plans[2], boqItem: null, activity: null },
    ]);
    expect(manager.find.mock.calls.map(call => call[0])).toEqual([BoqActivityPlan, BoqItem, Activity]);
  });
});
