import { BoqService } from './boq.service';
import { BoqItem } from './entities/boq-item.entity';
import { BoqSubItem } from './entities/boq-sub-item.entity';
import { MeasurementElement } from './entities/measurement-element.entity';

describe('BOQ read hierarchy', () => {
  it('preserves commercial rows, child measurements and empty arrays', async () => {
    const items = [{ id: 1, boqCode: 'A', epsNode: { id: 7 } }, { id: 2, boqCode: 'B', epsNode: null }];
    const children = [{ id: 11, boqItemId: 1 }, { id: 12, boqItemId: 1 }];
    const measurement = { id: 21, boqSubItemId: 11, qty: '2.000' };
    const manager = { find: jest.fn().mockResolvedValueOnce(items).mockResolvedValueOnce(children).mockResolvedValueOnce([measurement]) };
    const service = Object.create(BoqService.prototype) as BoqService;
    (service as any).dataSource = { transaction: (_isolation, fn) => fn(manager) };
    expect(await service.getProjectBoq(7)).toEqual([
      { id: 1, boqCode: 'A', epsNode: { id: 7 }, subItems: [{ id: 11, boqItemId: 1, measurements: [measurement] }, { id: 12, boqItemId: 1, measurements: [] }] },
      { id: 2, boqCode: 'B', epsNode: null, subItems: [] },
    ]);
    expect(manager.find.mock.calls.map(call => call[0])).toEqual([BoqItem, BoqSubItem, MeasurementElement]);
  });
});
