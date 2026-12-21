export type Scope = "FLOOR" | "UNIT" | "ROOM";
export type EntryMode = "PERCENTAGE" | "STATUS";
export type Status = "NOT_STARTED" | "IN_PROGRESS" | "ON_HOLD" | "COMPLETED" | "VERIFIED" | "NOT_APPLICABLE";
export type Location = { id: number; name: string; scope: Scope; floorId: number; unitId?: number; roomType?: string; path: string; tower: string };
export type Activity = { id: number; name: string; description: string; category?: string; scope: Scope; entryMode?: EntryMode; roomTypes: string[]; roomNames?: string[] | null; weight: number; sequence: number; predecessorId: number | null; vendorId: number | null; engineerId: number | null; scheduleActivityId: number | null; planningLinks?: Record<string,number>; plannedStart: string | null; plannedFinish: string | null; verificationRequired: boolean; active: boolean };
export type Progress = { activityId: number; targetId: number; percent: number; status: Status; remarks: string; revision: number; updatedByName: string; updatedAt: string; completedOn?: string|null; completedTargetDate?: string|null };
export type History = { id: number; percent: number; status: Status; remarks: string; actorName: string; createdAt: string };
export type TargetSchedule = { activityId: number; targetId: number; plannedFinish: string | null; achievedFinish: string | null; revision: number };
export type Board = { project: { id: number; name: string }; activities: Activity[]; locations: Location[]; progress: Progress[]; targetSchedule?: TargetSchedule[]; vendors: { id: number; name: string }[]; engineers: { id: number; name: string }[]; schedule: { id: number; activityName: string; activityCode: string }[]; fullAccess: boolean };
export const statusNames: Record<Status, string> = { NOT_STARTED: "Not started", IN_PROGRESS: "In progress", ON_HOLD: "On hold", COMPLETED: "Completed", VERIFIED: "Verified", NOT_APPLICABLE: "Not applicable" };
export const scopes: Scope[] = ["FLOOR", "UNIT", "ROOM"];
export const key = (activityId: number, targetId: number) => activityId + ":" + targetId;
export const locationKey = (l: Location) => l.scope + ":" + l.id;
export const naturalFloors = (locations:Location[]) => locations.filter(l=>l.scope==="FLOOR").sort((a,b)=>a.tower.localeCompare(b.tower,undefined,{numeric:true})||a.name.localeCompare(b.name,undefined,{numeric:true}));
export const targetEditable = (p?:Progress) => !p || (p.percent<100&&["NOT_STARTED","IN_PROGRESS"].includes(p.status));
export const entryLabel = (a: Activity, status: Status) => a.entryMode === "STATUS" && status === "IN_PROGRESS" ? "WIP" : statusNames[status];
export function parseSheetValue(text: string, mode?: EntryMode): number | null {
  const cleaned = text.trim().toLowerCase();
  const states: Record<string, number> = { ns: 0, "not started": 0, "not_started": 0, wip: 50, "in progress": 50, in_progress: 50, completed: 100 };
  if (mode === "STATUS" && Object.hasOwn(states, cleaned)) return states[cleaned];
  const numeric = cleaned.replace(/%$/, "").trim();
  if (!/^\d+(?:\.0+)?$/.test(numeric)) return null;
  const p = Number(numeric);
  return p <= 100 && (mode !== "STATUS" || [0,50,100].includes(p)) ? p : null;
}

export function hierarchyRows(locations: Location[], collapsed: ReadonlySet<string> = new Set()): Location[] {
  const units = new Map<number, Location[]>();
  const rooms = new Map<number, Location[]>();
  for (const l of locations) {
    if (l.scope === "UNIT") units.set(l.floorId, [...(units.get(l.floorId) || []), l]);
    if (l.scope === "ROOM" && l.unitId != null) rooms.set(l.unitId, [...(rooms.get(l.unitId) || []), l]);
  }
  return naturalFloors(locations).flatMap(f => [f, ...(collapsed.has(locationKey(f)) ? [] :
    (units.get(f.id) || []).flatMap(u => [u, ...(collapsed.has(locationKey(u)) ? [] : rooms.get(u.id) || [])]))]);
}
export function applies(a: Activity, l: Location) {
  if(a.scope!==l.scope)return false;
  if(a.scope!=="ROOM")return true;
  if(a.roomNames!=null)return a.roomNames.some(n=>n.trim().toLowerCase()===l.name.trim().toLowerCase());
  return !a.roomTypes.length || a.roomTypes.some(t=>t.toLowerCase()===l.roomType?.toLowerCase());
}
export function summarize(activities: Activity[], locations: Location[], progress: Map<string, Progress>, schedule?: Map<string, TargetSchedule>) {
  let count = 0, done = 0, hold = 0, overdue = 0, pendingVerification = 0, weighted = 0, totalWeight = 0, completed = 0, wip = 0;
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  for (const a of activities) for (const l of locations) {
    if (!applies(a, l)) continue;
    const p = progress.get(key(a.id, l.id));
    if (p?.status === "NOT_APPLICABLE") continue;
    count++;
    weighted += (p?.percent || 0) * a.weight; totalWeight += a.weight;
    const closed = p?.status === "VERIFIED" || (p?.status === "COMPLETED" && !a.verificationRequired);
    if (closed) done++;
    if (p?.status === "ON_HOLD") hold++;
    if (a.verificationRequired && p?.status === "COMPLETED") pendingVerification++;
    if (p?.status === "COMPLETED" || p?.status === "VERIFIED") completed++;
    if (p?.status === "IN_PROGRESS") wip++;
    const finish = p?.percent===100?p.completedTargetDate:schedule?.get(key(a.id,l.id))?.plannedFinish || a.plannedFinish;
    if (!closed && finish && finish < today) overdue++;
  }
  return { count, done, hold, overdue, pendingVerification, completed, wip, ns: count-completed-wip-hold, percent: totalWeight ? Math.round(weighted / totalWeight) : 0 };
}
