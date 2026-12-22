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
    const db={transaction:jest.fn()};const service=new WoAiMappingService(db as any,jobs as any,{} as any);
    jest.spyOn(service as any,'access').mockResolvedValue(undefined);
    const context=jest.spyOn(service as any,'context').mockResolvedValue({sources:[source],candidates:[candidate]});
    return {service,complete,context,db};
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
});
