import { sampling } from './material-sampling';

describe('Material ITP coverage',()=>{
  const receipt = {id:1,manufacturer:'Plant A',receivedDate:'2026-12-30',grade:'Fe 500'};
  const sample = (frequencyType:string, fields:object={}, rules:object={}) =>
    sampling({frequencyType,...rules} as any,{...receipt,...fields} as any);
  it('shares daily tests only within the same source, grade and date',()=>{
    const first=sample('SOURCE_DAY');
    expect(sample('SOURCE_DAY',{id:2,manufacturer:' plant A '})).toEqual(first);
    for(const change of [{manufacturer:'Plant B'},{grade:'Fe 415'},{receivedDate:'2026-12-31'}])
      expect(sample('SOURCE_DAY',change)).not.toEqual(first);
  });
  it('keeps each delivery separate and excludes non-applicable grades',()=>{
    expect(sample('EACH_LOAD',{id:2})).not.toEqual(sample('EACH_LOAD'));
    expect(sample('EACH_LOAD',{}, {applicableGrades:['Fe 415']})).toBeNull();
  });
  it('flags missing identifiers and never combines unidentified deliveries',()=>{
    expect(sample('SOURCE_DAY',{manufacturer:null})?.missing).toBeTruthy();
    expect(sample('SOURCE_DAY',{id:2,manufacturer:null})).not.toEqual(sample('SOURCE_DAY',{manufacturer:null}));
    expect(sample('LOT')?.missing).toBeTruthy();
    expect(sample('EACH_LOAD',{grade:''},{applicableGrades:['Fe 500']})?.missing).toBe('grade');
  });
});
