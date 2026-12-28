import {
  locationCompatibility,
  scheduleFloors,
  activityScope,
  measurementScope,
  resolveParentScope,
  shortlist,
  parseSuggestions,
  mappingReasoningEffort,
  buildMappingMemory,
  resolveRecommendedScope,
  storedRecommendedScope,
  type Candidate,
  type MappingSource,
} from './wo-ai-mapping.logic';

const location = {
  tower: 'Tower A',
  floor: 'Floor 1',
  towerKey: '1',
  floorKey: '11',
};
const source: MappingSource = {
  id: 7,
  description: 'Slab reinforcement',
  path: 'Tower A / Floor 1 / reinforcement',
  boq: 'steel reinforcement',
  measurement: 'slab',
  location,
  remaining: 20,
  uom: 'kg',
};
const candidate = (id: number, name: string, loc = location): Candidate => ({
  id,
  code: `A${id}`,
  name,
  path: 'Tower A / Floor 1',
  location: loc,
});
describe('AI WO candidate safety', () => {
  it.each(['Sixth Floor', 'Seventh Floor', 'Tenth Floor'])('uses the BOQ trade behind %s', description => {
    const loc = { ...location, floor: description === 'Sixth Floor' ? '6th' : description === 'Seventh Floor' ? '7th' : '10th' };
    const item = { ...source, description, path: '3C / MS Staircase Railing Work including Paint / ' + description,
      boq: '004 / 3C / MS Staircase Railing Work including Paint', location: loc };
    const railing = { ...candidate(5112, 'Basement to terrace'), path: 'Staircase / Staircase Railing work',
      location: { ...loc, floor: null, floorKey: null, floorKeys: [loc.floorKey], floorRange: 'Basement to terrace' } };
    expect(measurementScope(item)).toBe('ms staircase railing work including paint');
    expect(shortlist(item, [candidate(2, 'Wall painting', loc), railing], 20, [], true).map(c => c.id)).toEqual([5112]);
    expect(shortlist({ ...item, path: '3C / Acoustic insulation / ' + description, boq: 'Acoustic insulation' },
      [railing], 20, [], true)).toEqual([]);
  });
  it('uses the 3C schedule floor labels without treating a range as one floor', () => {
    const floors = ['Basement', 'Ground Floor', '1st', '10th', '11th', 'Terrace']
      .map((name, index) => ({ name, id: index + 9 }));
    expect(scheduleFloors('1st floor', floors)?.matches.map(f => f.id)).toEqual([11]);
    expect(scheduleFloors('Basement to terrace', floors)?.matches).toEqual(floors);
    expect(scheduleFloors('11 to 20', floors)?.matches.map(f => f.id)).toEqual([13]);
    const range = { ...location, floor: null, floorKey: null, floorKeys: ['11', '12'], floorRange: 'Basement to terrace' };
    const railing = { ...candidate(5112, 'Basement to terrace'), location: range, path: 'Common Area Finishes / Staircase / Staircase Railing work' };
    expect(activityScope(railing)).toBe('staircase railing work');
    expect(shortlist({ ...source, description: 'MS staircase railing work including paint' }, [railing], 10, [], true)).toHaveLength(1);
    expect(locationCompatibility({ ...location, floorKey: '13' }, range)).toBe('CONFLICT');
    expect(locationCompatibility({ ...location, towerKey: '2' }, range)).toBe('CONFLICT');
    expect(locationCompatibility({ ...location, unitKey: '101' }, range)).toBe('CONFLICT');
    const paint = { ...candidate(2515, '11 to 20'), location: { ...range, floorRange: '11 to 20', floorKeys: ['13'] }, path: 'External Development Civil / External painting / SECOND COAT PAINT' };
    const item = { ...source, description: 'External painting - 1 coat primer + 2 coats exterior emulsion' };
    expect(shortlist(item, [paint], 10, [], true)).toHaveLength(0);
    expect(shortlist({ ...item, location: { ...location, floorKey: '13', floor: '11th' } }, [paint], 10, [], true)).toHaveLength(1);
  });
  it.each([
    ['Kitchen Granite Platform including base support', 'Kitchen fit out', 'Kitchen pipe works'],
    ['Lift wall granite cladding', 'Lift lobby dado works', 'Toilet dado works'],
    ['Skirting', 'Floor finishes', 'Wall dado works'],
    ['Anti termite treatment', 'Foundation treatment', 'Foundation formwork'],
    ['External painting', 'Facade finishes', 'Internal painting'],
    ['Lift pit screed', 'Lift pit construction', 'Floor screed'],
    ['MS Staircase Railing including Paint', 'Staircase metal works', 'Balcony railing'],
    ['Flooring PCC', 'Floor base preparation', 'Vitrified tile flooring'],
    ['Utility shaft covering sheet', 'Shaft protection', 'Fire door fixing'],
  ])('finds a broader package for %s without substituting adjacent work', (work, parent, wrong) => {
    const item = { ...source, description: 'First Floor', boq: '004 / 3C / ' + work };
    const choices = [parent, wrong].map((path, i) => ({ ...candidate(i + 1, '1st floor'), path }));
    expect(shortlist(item, choices, 10, [], true).map(c => c.id)).toEqual([1]);
  });
  it.each([
    ['Flooring PCC', 'Vitrified Tile Flooring'],
    ['Lift pit Screed', 'Waterproofing Screed works'],
    ['Lift Wall Granite Cladding', 'Gypsum wall Plastering'],
    ['Toilet Antiskid Ceramic Tile Flooring', 'Toilet & Kitchen Tile dadoing works'],
    ['Kitchen Granite Platform including base support', 'Toilet & Kitchen Internal pipe works'],
    ['MS Staircase Railing Work including Paint', 'Balcony railing'],
    ['Living Dining Balcony Doors', 'Balcony Skirting'],
    ['Balcony cutout covering sheet', 'Balcony Flooring'],
    ['Utility shaft covering sheet', 'Fire Door fixing & Shaft doors fixing'],
  ])('excludes %s vs %s even with a shared floor label', (work, wrong) => {
    const item = { ...source, description: 'First Floor', boq: '004 / 3C / ' + work };
    const bad = { ...candidate(1, '1st floor'), path: 'Tower A / ' + wrong };
    const good = { ...bad, id: 2, path: 'Tower A / ' + work };
    expect(shortlist(item, [bad, good, good], 10, [], true).map(c => c.id)).toEqual([2]);
  });
  it.each([
    ['Cable termination', 'Electrical installation', 'Plumbing installation'],
    ['Ducting insulation', 'HVAC installation', 'Floor finishes'],
    ['Turf laying', 'Landscaping', 'Internal painting'],
  ])('ranks related trade work for %s above unrelated activities', (description, work, wrong) => {
    const choices = [candidate(1, wrong), candidate(2, work)];
    expect(shortlist({ ...source, description }, choices, 1, [], true)[0].id).toBe(2);
  });
  it('does not guess between activities with the same parent scope', () => {
    const choices = [candidate(1, 'Foundation'), candidate(2, 'Footing')].map(c => ({ ...c, path: 'Structure / Sub Structure Works' }));
    expect(resolveParentScope(choices, 'Sub Structure Works')).toBeNull();
  });
  it('does not treat two absent floors or an unspecified apartment as an exact match', () => {
    const tower = { tower: '3D', floor: null };
    expect(locationCompatibility(tower, tower)).toBe('UNKNOWN');
    expect(locationCompatibility(location, { ...location, unitKey: '101' })).toBe('UNKNOWN');
    expect(locationCompatibility({ ...location, unitKey: '101' }, { ...location, unitKey: '102' })).toBe('CONFLICT');
    expect(shortlist(source, [candidate(1, 'Slab reinforcement', { ...location, conflict: true })], 5)).toEqual([]);
  });
  it('ranks construction synonyms above adjacent stages', () => {
    expect(shortlist({ ...source, description: 'Slab shuttering', boq: 'RCC', measurement: 'Slab' },
      [candidate(1, 'Slab concrete'), candidate(2, 'Slab formwork')], 1)[0].id).toBe(2);
  });
  it('accepts numeric-string identifiers only when they are supplied local candidates', () => {
    expect(
      parseSuggestions(
        JSON.stringify({
          rows: [{ id: '7', activityId: '1', reason: 'match' }],
        }),
        new Map([[7, new Set([1])]]),
      ).get(7)?.activityId,
    ).toBe(1);
    expect(
      parseSuggestions(
        JSON.stringify({
          rows: [{ id: '7', activityId: '2', reason: 'wrong' }],
        }),
        new Map([[7, new Set([1])]]),
      ).get(7)?.activityId,
    ).toBeNull();
  });
  it('resolves a recommended activity name uniquely within its physical location', () => {
    const c = candidate(1, 'Slab reinforcement');
    expect(
      resolveRecommendedScope(
        source,
        [
          c,
          candidate(2, 'Slab reinforcement', {
            ...location,
            floor: 'Floor 10',
            floorKey: '110',
          }),
        ],
        'Slab reinforcement',
      )?.id,
    ).toBe(1);
    expect(
      resolveRecommendedScope(
        source,
        [c, candidate(2, 'Slab reinforcement')],
        'Slab reinforcement',
      ),
    ).toBeNull();
    expect(
      resolveRecommendedScope(
        source,
        [candidate(3, 'Slab concrete')],
        'Slab reinforcement',
      ),
    ).toBeNull();
    expect(
      storedRecommendedScope(
        'Saved mapping precedent: Slab reinforcement. Suggested scope: Slab reinforcement. Match',
      ),
    ).toBe('Slab reinforcement');
  });
  it('excludes different towers and floor 10', () => {
    const choices = shortlist(
      source,
      [
        candidate(1, 'Slab reinforcement'),
        candidate(2, 'Slab reinforcement', {
          ...location,
          tower: 'Tower B',
          towerKey: '2',
        }),
        candidate(3, 'Slab reinforcement', {
          ...location,
          floor: 'Floor 10',
          floorKey: '110',
        }),
      ],
      6,
    );
    expect(choices.map((c) => c.id)).toEqual([1]);
  });
  it('rejects identical labels with different location identifiers', () =>
    expect(
      locationCompatibility(location, { ...location, towerKey: '2' }),
    ).toBe('CONFLICT'));
  it('treats missing floor as unknown', () =>
    expect(
      locationCompatibility(location, { tower: 'Tower A', floor: null }),
    ).toBe('UNKNOWN'));
  it('ranks relevant trade above unrelated scope', () =>
    expect(
      shortlist(
        source,
        [candidate(1, 'Wall painting'), candidate(2, 'Slab reinforcement')],
        1,
      )[0].id,
    ).toBe(2));
  it('rejects invented candidate/source IDs and does not accept quantity output', () => {
    const parsed = parseSuggestions(
      JSON.stringify({
        rows: [
          { id: 7, activityId: 999, quantity: 800, reason: 'made up' },
          { id: 8, activityId: 1 },
        ],
      }),
      new Map([[7, new Set([1])]]),
    );
    expect(parsed.get(7)).toEqual({ activityId: null, reason: 'made up' });
    expect(parsed.has(8)).toBe(false);
  });
  it('fails malformed response', () =>
    expect(() => parseSuggestions('{"x":1}', new Map())).toThrow());
  it('chooses reasoning settings only for known compatible OpenRouter models', () => {
    expect(
      mappingReasoningEffort('openrouter', 'deepseek/deepseek-v4.1-flash-1214'),
    ).toBe('none');
    expect(
      mappingReasoningEffort(
        'openrouter',
        'deepseek/deepseek-v4.1-flash-20261214',
      ),
    ).toBe('none');
    expect(
      mappingReasoningEffort('openrouter', 'google/gemini-3.1-flash-lite'),
    ).toBe('minimal');
    expect(
      mappingReasoningEffort('openrouter', 'deepseek/deepseek-r1'),
    ).toBeUndefined();
    expect(
      mappingReasoningEffort('azure', 'deepseek/deepseek-v4.1-flash-1214'),
    ).toBeUndefined();
  });
  it('learns only a unique equivalent activity in the requested tower and floor', () => {
    const locB = {
      tower: 'Tower B',
      floor: 'Floor 1',
      towerKey: '2',
      floorKey: '21',
    };
    const a = { ...source, existing: [] };
    const b = {
      ...source,
      id: 8,
      location: locB,
      path: 'Tower B / Floor 1 / reinforcement',
      remaining: 0,
      existing: [{ activityId: 2, quantity: 20 }],
    };
    const c1 = candidate(1, 'Slab reinforcement');
    const c2 = {
      ...candidate(2, 'Slab reinforcement', locB),
      path: 'Tower B / Floor 1',
    };
    const learn = buildMappingMemory([a, b], [c1, c2]);
    expect(learn(a, [c1, c2])?.activityId).toBe(1);
    const duplicate = { ...c1, id: 3 };
    expect(
      buildMappingMemory([a, b], [c1, c2, duplicate])(a, [c1, c2, duplicate]),
    ).toBeNull();
    expect(learn({ ...a, uom: 'm3' }, [c1, c2])).toBeNull();
    expect(
      learn(
        { ...a, location: { ...location, floor: 'Floor 10', floorKey: '110' } },
        [c1, c2],
      ),
    ).toBeNull();
  });
  it('excludes targets in a different block and prioritizes reference scope', () => {
    expect(
      locationCompatibility(
        { ...location, blockKey: 'a' },
        { ...location, blockKey: 'b' },
      ),
    ).toBe('CONFLICT');
    expect(
      shortlist(
        source,
        [candidate(1, 'Slab reinforcement'), candidate(2, 'Rebar fixing')],
        1,
        [{ activity: 'rebar fixing' }],
      )[0].id,
    ).toBe(2);
  });
});
