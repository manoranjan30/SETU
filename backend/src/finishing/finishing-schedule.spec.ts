import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { FinishingService } from './finishing.service';
import { FinishingTargetSchedule, FinishingScheduleHistory, FinishingProgress } from './finishing.entity';

describe('Finishing schedule dates', () => {
  const user = { id: 1, roles: ['Admin'] };
  const location = { id: 71, scope: 'UNIT', floorId: 50, unitId: 71 };
  const activity = { id: 12, scope: 'UNIT', active: true };
  function setup() {
    const manager = { query: jest.fn(), find: jest.fn().mockResolvedValue([activity]), findOne: jest.fn().mockResolvedValue({id:1,username:'admin',displayName:'Site Engineer'}), findOneBy: jest.fn().mockResolvedValue(null), create: jest.fn((_entity, value) => value), save: jest.fn(value => Promise.resolve(value)) };
    const service = new FinishingService({ transaction: async fn => fn(manager) } as any, {} as any);
    const context = jest.spyOn(service as any,'context').mockResolvedValue({ locations: [location] });
    return { manager, service, context };
  }
  it('saves target dates with the schedule permission', async () => {
    const {service,manager,context}=setup();
    await expect(service.saveSchedule(7,12,71,user,{plannedFinish:'2026-01-05',revision:0})).resolves.toMatchObject({plannedFinish:'2026-01-05',achievedFinish:null,revision:1,updatedById:1});
    expect(context).toHaveBeenCalledWith(7,user,'EXECUTION.FINISHING.SCHEDULE');
    expect(manager.create.mock.calls[0][0]).toBe(FinishingTargetSchedule);
    expect(manager.create.mock.calls[1][0]).toBe(FinishingScheduleHistory);
    expect(manager.create.mock.calls[1][1]).toMatchObject({actorId:1,actorName:'Site Engineer',before:{plannedFinish:null,achievedFinish:null},after:{plannedFinish:'2026-01-05',achievedFinish:null}});
  });
  it('records previous saved dates on revision', async () => {
    const {service,manager}=setup();manager.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({revision:2,plannedFinish:'2026-01-01',achievedFinish:'2026-01-02'});
    await service.saveSchedule(7,12,71,user,{plannedFinish:'2026-01-04',revision:2});
    expect(manager.create.mock.calls[1][1]).toMatchObject({before:{plannedFinish:'2026-01-01',achievedFinish:'2026-01-02'},after:{plannedFinish:'2026-01-04',achievedFinish:'2026-01-02'}});
  });
  it('rejects stale edits', async () => {
    const {service,manager}=setup();manager.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({revision:2});
    await expect(service.saveSchedule(7,12,71,user,{plannedFinish:'2026-01-05',revision:1})).rejects.toThrow(ConflictException);
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('rejects unauthorized planning', async () => {
    const {service,context,manager}=setup();context.mockRejectedValue(new ForbiddenException());
    await expect(service.saveSchedule(7,12,71,user,{plannedFinish:'2026-01-05',revision:0})).rejects.toThrow(ForbiddenException);
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('rejects manually entered achieved dates', async () => {
    const {service,manager}=setup();
    await expect(service.saveSchedule(7,12,71,user,{achievedFinish:'2099-01-01',revision:0})).rejects.toThrow(BadRequestException);
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('rejects target changes after completion', async()=>{
    const {service,manager}=setup();manager.findOneBy.mockImplementation(async entity=>entity===FinishingProgress?{percent:100,status:'COMPLETED'}:null);
    await expect(service.saveSchedule(7,12,71,user,{plannedFinish:'2026-01-05',revision:0})).rejects.toThrow(/Only not started or WIP/);expect(manager.save).not.toHaveBeenCalled();
  });
});
