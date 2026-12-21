import { BadRequestException } from '@nestjs/common';
import { FinishingActivity, FinishingScope, FinishingStatus, FinishingEntryMode } from './finishing.entity';

export interface FinishingLocation {
  id: number;
  name: string;
  scope: FinishingScope;
  floorId: number;
  unitId?: number;
  roomType?: string | null;
  path: string;
  tower: string;
}

export function applies(activity: FinishingActivity, location: FinishingLocation) {
  if (activity.scope !== location.scope) return false;
  if (activity.scope !== 'ROOM') return true;
  if (activity.roomNames != null) return activity.roomNames.some(name => name.trim().toLowerCase() === location.name.trim().toLowerCase());
  // Legacy records retain their original applicability until explicitly configured.
  return !activity.roomTypes.length || activity.roomTypes.some(type => type.toLowerCase() === location.roomType?.toLowerCase());
}

export function progressValue(status: FinishingStatus, percent: number, entryMode: FinishingEntryMode = 'PERCENTAGE') {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new BadRequestException('Progress must be a whole percentage from 0 to 100.');
  if (!['NOT_STARTED','IN_PROGRESS','ON_HOLD','COMPLETED','VERIFIED','NOT_APPLICABLE'].includes(status)) throw new BadRequestException('Invalid status.');
  if (status === 'COMPLETED' || status === 'VERIFIED') return 100;
  if (status === 'NOT_STARTED' || status === 'NOT_APPLICABLE') return 0;
  if (status === 'IN_PROGRESS' && (percent === 0 || percent === 100)) throw new BadRequestException('In progress requires 1 to 99 percent.');
  if (entryMode === 'STATUS' && status === 'IN_PROGRESS' && percent !== 50) throw new BadRequestException('WIP requires 50 percent for status-based activities.');
  if (status === 'ON_HOLD' && percent === 100) throw new BadRequestException('A completed activity cannot be on hold.');
  return percent;
}

export function dependencyLocations(predecessor: FinishingActivity, target: FinishingLocation, locations: FinishingLocation[]) {
  if (target.scope === 'ROOM' && predecessor.scope === 'ROOM') {
    return applies(predecessor, target) ? [target] : [];
  }
  return locations.filter((location) => applies(predecessor, location) && location.floorId === target.floorId &&
    (target.scope === 'FLOOR' || predecessor.scope === 'FLOOR' || location.unitId === target.unitId));
}

export function assertAcyclic(activities: FinishingActivity[], id: number, predecessorId: number | null) {
  const visited = new Set<number>([id]);
  let next = predecessorId;
  while (next != null) {
    if (visited.has(next)) throw new BadRequestException('Circular finishing activity dependency.');
    visited.add(next);
    const activity = activities.find((item) => item.id === next && item.active);
    if (!activity) throw new BadRequestException('Predecessor must be an active activity in this project.');
    next = activity.predecessorId;
  }
}
