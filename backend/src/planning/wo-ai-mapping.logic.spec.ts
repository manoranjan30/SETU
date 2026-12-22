import {locationCompatibility, shortlist,parseSuggestions, mappingReasoningEffort, type Candidate,type MappingSource} from './wo-ai-mapping.logic';

const location={tower:'Tower A',floor:'Floor 1',towerKey:'1',floorKey:'11'};
const source:MappingSource={id:7,description:'Slab reinforcement',path:'Tower A / Floor 1 / reinforcement',boq:'steel reinforcement',measurement:'slab',location,remaining:20,uom:'kg'};
const candidate=(id:number,name:string,loc=location):Candidate=>({id,code:`A${id}`,name,path:'Tower A / Floor 1',location:loc});
describe('AI WO candidate safety',()=>{
  it('excludes different towers and floor 10',()=>{
    const choices=shortlist(source,[candidate(1,'Slab reinforcement'),candidate(2,'Slab reinforcement',{...location,tower:'Tower B',towerKey:'2'}),candidate(3,'Slab reinforcement',{...location,floor:'Floor 10',floorKey:'110'})],6);
    expect(choices.map(c=>c.id)).toEqual([1]);
  });
  it('rejects identical labels with different location identifiers',()=>expect(locationCompatibility(location,{...location,towerKey:'2'})).toBe('CONFLICT'));
  it('treats missing floor as unknown',()=>expect(locationCompatibility(location,{tower:'Tower A',floor:null})).toBe('UNKNOWN'));
  it('ranks relevant trade above unrelated scope',()=>expect(shortlist(source,[candidate(1,'Wall painting'),candidate(2,'Slab reinforcement')],1)[0].id).toBe(2));
  it('rejects invented candidate/source IDs and does not accept quantity output',()=>{
    const parsed=parseSuggestions(JSON.stringify({rows:[{id:7,activityId:999,quantity:800,reason:'made up'},{id:8,activityId:1}]}),new Map([[7,new Set([1])]]));
    expect(parsed.get(7)).toEqual({activityId:null,reason:'made up'});expect(parsed.has(8)).toBe(false);
  });
  it('fails malformed response',()=>expect(()=>parseSuggestions('{"x":1}',new Map())).toThrow());
  it('chooses reasoning settings only for known compatible OpenRouter models',()=>{
    expect(mappingReasoningEffort('openrouter','deepseek/deepseek-v4.1-flash-1214')).toBe('none');
    expect(mappingReasoningEffort('openrouter','deepseek/deepseek-v4.1-flash-20261214')).toBe('none');
    expect(mappingReasoningEffort('openrouter','google/gemini-3.1-flash-lite')).toBe('minimal');
    expect(mappingReasoningEffort('openrouter','deepseek/deepseek-r1')).toBeUndefined();
    expect(mappingReasoningEffort('azure','deepseek/deepseek-v4.1-flash-1214')).toBeUndefined();
  });
});
