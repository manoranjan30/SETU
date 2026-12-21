import { FinishingActivity } from './finishing.entity';
import { applies, assertAcyclic, dependencyLocations, FinishingLocation, progressValue } from './finishing.logic';

const activity = (id: number, scope: FinishingActivity['scope'], roomTypes: string[] = [], predecessorId: number | null = null) =>
  ({ id, scope, roomTypes, predecessorId, active: true } as FinishingActivity);
const floor: FinishingLocation = { id: 1, scope: 'FLOOR', floorId: 1, name: 'Floor 1', tower: 'A', path: 'A / 1' };
const unit: FinishingLocation = { ...floor, id: 2, scope: 'UNIT', unitId: 2 };
const room: FinishingLocation = { ...unit, id: 3, scope: 'ROOM', roomType: 'Kitchen' };
const bathroom: FinishingLocation = { ...room, id: 4, roomType: 'Bathroom' };
const otherUnit: FinishingLocation = { ...room, id: 5, unitId: 6 };
const locations = [floor, unit, room, bathroom, otherUnit];

describe('Finishing workflow rules', () => {
  it('uses only matching levels and room types', () => {
    expect(applies(activity(1, 'FLOOR'), unit)).toBe(false);
    expect(applies(activity(1, 'ROOM', ['kitchen']), room)).toBe(true);
    expect(applies(activity(1, 'ROOM', ['Kitchen']), bathroom)).toBe(false);
  });
  it('uses explicit room names ahead of legacy room types', () => {
    const a = { ...activity(1,'ROOM'), roomNames: ['bedroom 1'] };
    const selected = { ...room, name: 'Bedroom 1', roomType: 'Bedroom' };
    expect(applies(a,selected)).toBe(true);
    expect(applies(a,{...selected,name:'Bedroom 2'})).toBe(false);
    expect(applies(a,unit)).toBe(false);
    expect(applies({...a,roomNames:[]},selected)).toBe(false);
    expect(applies(activity(2,'UNIT'),selected)).toBe(false);
  });
  it('checks dependencies at the corresponding room, unit or floor', () => {
    expect(dependencyLocations(activity(1,'ROOM'), room, locations)).toEqual([room]);
    expect(dependencyLocations(activity(1,'ROOM',['Bathroom']), room, locations)).toEqual([]);
    expect(dependencyLocations(activity(1,'UNIT'), room, locations)).toEqual([unit]);
    expect(dependencyLocations(activity(1,'ROOM'), unit, locations)).toEqual([room,bathroom]);
    expect(dependencyLocations(activity(1,'ROOM'),floor,locations)).toEqual([room,bathroom,otherUnit]);
    expect(dependencyLocations(activity(1,'FLOOR'),room,locations)).toEqual([floor]);
  });
  it('rejects missing and cyclic predecessors', () => {
    const a = activity(1,'UNIT',[],2), b = activity(2,'UNIT');
    expect(() => assertAcyclic([a,b],2,1)).toThrow(/Circular/);
    expect(() => assertAcyclic([a,b],3,99)).toThrow(/active activity/);
    expect(() => assertAcyclic([a,b],3,1)).not.toThrow();
  });
  it('normalizes end states and validates partial progress', () => {
    expect(progressValue('COMPLETED', 30)).toBe(100);
    expect(progressValue('VERIFIED', 0)).toBe(100);
    expect(progressValue('NOT_APPLICABLE', 70)).toBe(0);
    expect(progressValue('IN_PROGRESS', 37)).toBe(37);
    expect(() => progressValue('IN_PROGRESS', 100)).toThrow();
    expect(() => progressValue('ON_HOLD', 100)).toThrow();
    expect(() => progressValue('ON_HOLD', -1)).toThrow();
  });
  it('enforces 0 / 50 / 100 for status-based entries', () => {
    expect(progressValue('NOT_STARTED', 0, 'STATUS')).toBe(0);
    expect(progressValue('IN_PROGRESS', 50, 'STATUS')).toBe(50);
    expect(progressValue('COMPLETED', 100, 'STATUS')).toBe(100);
    expect(() => progressValue('IN_PROGRESS', 60, 'STATUS')).toThrow(/WIP/);
    expect(progressValue('IN_PROGRESS', 60, 'PERCENTAGE')).toBe(60);
  });
});
