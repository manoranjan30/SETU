import { BadRequestException } from '@nestjs/common';
import { WoAiMappingService } from './wo-ai-mapping.service';
import { AiProviderError } from '../ai-insights/providers/ai-provider-error';

describe('WO AI review boundary',()=>{
  const location={tower:'A',floor:'1',towerKey:'1',floorKey:'11'};
  const source={id:1,description:'Steel reinforcement',boq:'Rebar',measurement:'Slab',path:'A/1',location,remaining:10,uom:'kg',eligible:true,existing:[]};
  const candidate={id:2,name:'Slab reinforcement',code:'A2',path:'A/1',location};
  function setup(configOverrides:Record<string,unknown>={}){
    const complete=jest.fn().mockResolvedValue({text:JSON.stringify({rows:[{id:1,activityId:2,reason:'Same floor and scope'}]}),modelUsed:'test',tokensUsed:120});
    const jobs={provider:jest.fn().mockResolvedValue({provider:{complete},config:{model:'test',maxTokens:1000,...configOverrides},limits:{maxRows:2,maxCandidates:3,maxInputChars:10000,maxOutputTokens:200}})};
    const queue=new Map<number,any>();
    const db={transaction:jest.fn(),manager:{findBy:jest.fn(async()=>[...queue.values()])},getRepository:jest.fn(()=>({upsert:jest.fn(async rows=>{for(const row of rows)queue.set(row.workOrderItemId,row);})}))};const service=new WoAiMappingService(db as any,jobs as any,{} as any);
    jest.spyOn(service as any,'access').mockResolvedValue(undefined);
    const context=jest.spyOn(service as any,'context').mockResolvedValue({sources:[source],candidates:[candidate]});
    return {service,complete,context,db,queue,jobs};
  }
  it('returns a bounded proposal without writing a mapping',async()=>{
    const {service,complete,db}=setup();const result=await service.suggest(7,{id:1},[1]);
    expect(result.rows[0].activityId).toBe(2);expect(result.tokens).toBe(120);expect(complete.mock.calls[0][0].maxTokens).toBe(200);expect(db.transaction).not.toHaveBeenCalled();
  });
  it('does not call a model for cross-floor candidates',async()=>{
    const {service,complete,context}=setup();context.mockResolvedValue({sources:[source],candidates:[{...candidate,location:{...location,floor:'10',floorKey:'110'}}]});
    const result=await service.suggest(7,{id:1},[1]);expect(result.rows[0].activityId).toBeNull();expect(complete).not.toHaveBeenCalled();
  });
  it('rejects oversized requests before inference',async()=>{
    const {service,complete}=setup();await expect(service.suggest(7,{id:1},[1,2,3])).rejects.toThrow(BadRequestException);expect(complete).not.toHaveBeenCalled();
  });
  it('exposes provider billing failures with a trace and no writes',async()=>{
    const {service,complete,db}=setup();complete.mockRejectedValue(new AiProviderError(402,'HTTP_ERROR'));
    await expect(service.suggest(7,{id:1},[1])).rejects.toThrow(/credits or budget/);expect(db.transaction).not.toHaveBeenCalled();
  });
  it('requests reasoning off for DeepSeek 1214 without increasing the configured budget',async()=>{
    const {service,complete,db}=setup({provider:'openrouter',model:'deepseek/deepseek-v4.1-flash-1214'});
    const result=await service.suggest(7,{id:1},[1]);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({reasoningEffort:'none',maxTokens:200,strictJson:true}));
    expect(result.rows[0].activityId).toBe(2);
    expect(result.trace.find(e=>e.stage==='MODEL')?.message).toContain('reasoning none');
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('reports reasoning-only exhaustion specifically and never retries or writes',async()=>{
    const {service,complete,db}=setup({provider:'openrouter',model:'deepseek/deepseek-v4.1-flash-1214'});
    complete.mockResolvedValue({text:'',modelUsed:'deepseek/deepseek-v4.1-flash-1214',finishReason:'length',outputTokens:200,reasoningTokens:200,tokensUsed:400});
    await expect(service.suggest(7,{id:1},[1])).rejects.toThrow(/entire 200-token output budget on reasoning/);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('distinguishes truncated visible JSON from reasoning-only exhaustion',async()=>{
    const {service,complete,db}=setup();
    complete.mockResolvedValue({text:'{"rows":[',modelUsed:'test',finishReason:'length',outputTokens:200,reasoningTokens:0});
    await expect(service.suggest(7,{id:1},[1])).rejects.toThrow(/Increase both model Max Tokens and WO Mapping Output Token Cap/);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('defers abstentions persistently and never sends them to the provider a second time',async()=>{
    const {service,complete,queue}=setup();
    complete.mockResolvedValue({text:JSON.stringify({rows:[{id:1,activityId:null,reason:'Ambiguous scope'}]}),modelUsed:'test',tokensUsed:20});
    await service.suggest(7,{id:1},[1]);
    expect(queue.get(1)).toMatchObject({status:'DEFERRED',reason:'Ambiguous scope',projectId:7});
    const result=await service.suggest(7,{id:2},[1]);
    expect(result.tokens).toBe(0);expect(result.rows[0].activityId).toBeNull();expect(complete).toHaveBeenCalledTimes(1);
  });
  it('retains proposed results without repeating a paid request',async()=>{
    const {service,complete,queue}=setup();await service.suggest(7,{id:1},[1]);
    expect(queue.get(1).status).toBe('PROPOSED');
    const result=await service.suggest(7,{id:2},[1]);expect(result.rows[0].activityId).toBe(2);expect(complete).toHaveBeenCalledTimes(1);
  });
  it('uses a verified cross-tower example without calling AI',async()=>{
    const {service,complete,context,db}=setup();const b={tower:'B',floor:'1',towerKey:'2',floorKey:'21'};
    context.mockResolvedValue({sources:[source,{...source,id:3,location:b,path:'B/1',remaining:0,existing:[{activityId:4,quantity:10}]}],candidates:[candidate,{...candidate,id:4,location:b,path:'B/1'}]});
    const result=await service.suggest(7,{id:1},[1]);expect(result.rows[0]).toMatchObject({activityId:2,origin:'LEARNED'});expect(complete).not.toHaveBeenCalled();expect(db.transaction).not.toHaveBeenCalled();
  });
  it('keeps rows that do not fit the current output budget in the new queue',async()=>{
    const {service,complete,context,queue,jobs}=setup();
    jobs.provider.mockResolvedValue({provider:{complete},config:{model:'test',maxTokens:1000},limits:{maxRows:2,maxCandidates:3,maxInputChars:10000,maxOutputTokens:100}});
    context.mockResolvedValue({sources:[source,{...source,id:3}],candidates:[candidate]});
    const result=await service.suggest(7,{id:1},[1,3]);
    expect(JSON.parse(complete.mock.calls[0][0].userPrompt)).toHaveLength(1);
    expect(queue.has(3)).toBe(false);expect(result.rows[1].reason).toContain('Remains in the new queue');
  });
  it('rechecks deferred rows against new saved links without sending them to AI',async()=>{
    const {service,complete,context,queue}=setup();
    queue.set(1,{workOrderItemId:1,status:'DEFERRED',activityId:null,reason:'Ambiguous',origin:'AI'});
    const b={tower:'B',floor:'1',towerKey:'2',floorKey:'21'};
    context.mockResolvedValue({sources:[source,{...source,id:3,location:b,path:'B/1',remaining:0,existing:[{activityId:4,quantity:10}]}],candidates:[candidate,{...candidate,id:4,location:b,path:'B/1'}]});
    const result=await service.suggest(7,{id:1},[1]);expect(result.rows[0]).toMatchObject({activityId:2,origin:'LEARNED'});expect(queue.get(1).status).toBe('PROPOSED');expect(complete).not.toHaveBeenCalled();
  });
});
