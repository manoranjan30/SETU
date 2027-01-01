import { FinishingService } from './finishing.service';
import { FinishingProgress, FinishingTargetSchedule, FinishingScheduleHistory } from './finishing.entity';

describe('Finishing batch saves',()=>{
  const user={id:1,roles:['Admin']};
  const activity={id:12,scope:'UNIT',active:true,entryMode:'STATUS'};
  const cells=Array.from({length:100},(_,i)=>({activityId:12,targetId:i+1,revision:0}));
  function setup(){
    const manager={
      query:jest.fn(),find:jest.fn().mockResolvedValue([activity]),
      findOne:jest.fn().mockResolvedValue({id:1,username:'admin'}),
      findBy:jest.fn().mockResolvedValue([]),create:jest.fn((_entity,value)=>value),
      save:jest.fn(async value=>value),insert:jest.fn(),
    };
    const service=new FinishingService({transaction:async fn=>fn(manager)} as any,{} as any);
    const context=jest.spyOn(service as any,'context').mockResolvedValue({locations:cells.map(c=>({id:c.targetId,scope:'UNIT',unitId:c.targetId,floorId:1}))});
    return {service,manager,context};
  }
  it.each(['progress','schedule'] as const)('uses bounded database calls for 100 %s cells',async kind=>{
    const {manager,service,context}=setup();
    const entries=cells.map(c=>kind==='progress'?{...c,status:'IN_PROGRESS' as const,percent:50}:{...c,plannedFinish:'2027-01-01'});
    const result=await service.saveBatch(7,user,kind,entries);
    expect(result.saved).toHaveLength(100);
    expect(result.errors).toEqual([]);
    expect(context).toHaveBeenCalledTimes(1);
    expect(manager.query).toHaveBeenCalledTimes(1);
    expect(manager.find).toHaveBeenCalledTimes(1);
    expect(manager.findOne).toHaveBeenCalledTimes(1);
    expect(manager.findBy).toHaveBeenCalledTimes(2);
    expect(manager.save).toHaveBeenCalledTimes(1);
    expect(manager.insert).toHaveBeenCalledTimes(1);
    expect(manager.insert.mock.calls[0][1]).toHaveLength(100);
  });
  it('keeps stale, completed and out-of-scope edits out of the schedule history',async()=>{
    const {manager,service}=setup();
    manager.findBy.mockImplementation(async entity=>entity===FinishingProgress?[{...cells[0],percent:100,status:'COMPLETED'}]:entity===FinishingTargetSchedule?[{...cells[1],revision:2}]:[]);
    const result=await service.saveBatch(7,user,'schedule',[...cells.slice(0,3),{...cells[0],targetId:200}].map(c=>({...c,plannedFinish:'2027-01-01'})));
    expect(result.errors.map(e=>e.targetId)).toEqual([1,2,200]);
    expect(result.saved).toHaveLength(1);
    expect(manager.insert).toHaveBeenCalledWith(FinishingScheduleHistory,[expect.objectContaining({targetId:3,actorId:1})]);
  });
  it('refuses duplicates and verification through the progress sheet',async()=>{
    const {service,manager}=setup();
    const entry={...cells[0],status:'COMPLETED' as const,percent:100};
    await expect(service.saveBatch(7,user,'progress',[entry,entry])).rejects.toThrow();
    await expect(service.saveBatch(7,user,'progress',[{...entry,status:'VERIFIED'}])).rejects.toThrow();
    expect(manager.save).not.toHaveBeenCalled();
  });
});
