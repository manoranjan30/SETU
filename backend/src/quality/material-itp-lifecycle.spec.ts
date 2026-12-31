import { MaterialItpService } from './material-itp.service';

describe('Material receipts and ITP lifecycle',()=>{
  const service=Object.create(MaterialItpService.prototype);
  const plan={id:11,projectId:7,materialName:'Cement',defaultUom:'MT',alternateUoms:['bags'],status:'APPROVED',approvalStatus:'APPROVED'};
  it('uses the default, accepts alternatives and rejects unrelated units',()=>{
    expect(service.receiptUnit(plan)).toBe('MT');
    expect(service.receiptUnit(plan,' BAGS ')).toBe('bags');
    expect(()=>service.receiptUnit(plan,'L')).toThrow();
    expect(service.receiptUnit(null,'kg')).toBe('kg');
  });
  it('saves a receipt without a plan and does not generate checks',async()=>{
    const repo={find:async()=>[],create:(data:any)=>data,save:async(data:any)=>({...data,id:1}),findOne:async()=>({id:1})};
    const save=jest.spyOn(repo,'save');
    const app=Object.assign(Object.create(service),{receiptRepo:{...repo,manager:{transaction:(fn:any)=>fn({query:async()=>{},getRepository:()=>repo})}},coverReceipt:jest.fn()});
    await app.createReceipt(7,{materialName:'Water',batchNumber:'B1',uom:'L'});
    expect(save).toHaveBeenCalledWith(expect.objectContaining({itpTemplateId:null,status:'NO_ACTIVE_ITP',uom:'L'}));
    expect(app.coverReceipt).not.toHaveBeenCalled();
  });
  it('requires reasons and retains the actor and history across reactivation',async()=>{
    const item={...plan};
    const repo={findOneByOrFail:async()=>item,findBy:async()=>[],save:async(data:any)=>data};
    const app=Object.assign(Object.create(service),{templateRepo:{manager:{transaction:(fn:any)=>fn({query:async()=>{},getRepository:()=>repo})}}});
    await expect(app.activateTemplate(11,5,' ')).rejects.toThrow();
    await app.activateTemplate(11,5,'Approved');
    await app.activateTemplate(11,5,'Paused',false);
    expect(item.status).toBe('INACTIVE');
    const result=await app.activateTemplate(11,5,'Resume');
    expect(result.status).toBe('ACTIVE');
    expect(result.lifecycleHistory.map((v:any)=>[v.userId,v.reason])).toEqual([[5,'Approved'],[5,'Paused'],[5,'Resume']]);
  });
});
