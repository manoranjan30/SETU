import api from "../api/axios";
import { snagService, type SnagListDetail } from "../services/snag.service";

export type PendingSnag = {
  id: string; owner: number; project: number; list: number; stage: number; level: number;
  action: string; path: string; body: Record<string, unknown>; photos: File[];
  photoKey?: string; urls: string[]; created: string; item?: number;
  sent?: boolean; problem?: string;
};

let database: Promise<IDBDatabase> | undefined;
async function storage<T>(store: string, write: boolean, work: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  database ??= new Promise((resolve, reject) => {
    const open = indexedDB.open("setu-mobile-snags", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("queue", { keyPath: "id" }).createIndex("owner", "owner");
      open.result.createObjectStore("views");
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => { database = undefined; reject(open.error); };
  });
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, write ? "readwrite" : "readonly");
    const result = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(result.result);
    tx.onabort = () => reject(tx.error);
  });
}

export async function cachedSnag<T>(key: string, fetch: () => Promise<T>): Promise<T> {
  try {
    const result = await fetch();
    await storage("views", true, s => s.put(result, key)).catch(() => undefined);
    return result;
  } catch (error) {
    if ((error as { response?: unknown }).response) throw error;
    const cached = await storage<T>("views", false, s => s.get(key));
    if (cached === undefined) throw error;
    return cached;
  }
}

export const pendingSnags = async (owner: number) =>
  (await storage<PendingSnag[]>("queue", false, s => s.index("owner").getAll(owner)))
    .sort((a,b) => a.created.localeCompare(b.created));
const save = (job: PendingSnag) => storage("queue", true, s => s.put(job));
const notify = () => window.dispatchEvent(new Event("snag-queue"));
export async function enqueueSnag(job: PendingSnag) {
  await storage("queue", true, s => s.add(job));
  notify();
}

export async function resolveSnag(job: PendingSnag, retry: boolean) {
  if (!job.problem) return;
  const change = async () => {
    const current = (await pendingSnags(job.owner)).find(row => row.id === job.id);
    if (!current?.problem) return;
    if (retry) await save({ ...current, problem: undefined, sent: false });
    else await storage("queue", true, s => s.delete(job.id));
    notify();
  };
  if (navigator.locks) await navigator.locks.request("setu-snags-" + job.owner, change);
  else await change();
}

export async function uploadPointPhoto(file: File) {
  const body = new FormData();
  body.append("file", file);
  const { data } = await api.post("/files/upload", body);
  const url = data?.url || data?.path || data?.fileUrl;
  if (typeof url !== "string" || !url) throw new Error("Upload returned no file URL");
  return url;
}

async function deliver(job: PendingSnag, active: () => boolean) {
  if (job.action !== "raise") {
    const list = await snagService.getList(job.project, job.list);
    const round = list.rounds.find(r => r.roundNumber === job.stage);
    const item = round?.items.find(i => i.id === job.item);
    const expected = job.action === "confirm" || job.action === "reject" ? "rectified" : "open";
    if (!round || list.currentRound !== job.stage || round.finalClosureSignedAt ||
        (round.currentVerifierLevel || round.activeVerifierLevel?.levelOrder || 1) !== job.level ||
        (job.item && item?.status !== expected) || job.sent) {
      job.problem = "Check server status before resubmitting. The point or approval may have changed.";
      await save(job);
      return;
    }
  }
  while (job.urls.length < job.photos.length) {
    if (!active()) return;
    job.urls.push(await uploadPointPhoto(job.photos[job.urls.length]));
    await save(job);
  }
  const body = { ...job.body, ...(job.photoKey ? { [job.photoKey]: job.urls } : {}) };
  if (!active()) return;
  job.sent = true;
  await save(job);
  if (!active()) return;
  const { data } = await api.post<SnagListDetail>(job.path, body);
  await storage("views", true, s => s.put(data, `${job.owner}:${job.project}:list:${job.list}`));
  await storage("queue", true, s => s.delete(job.id));
  if (active()) window.dispatchEvent(new CustomEvent("snag-synced", { detail: data }));
}

const running = new Set<number>();
export async function syncSnags(owner: number, active: () => boolean) {
  if (running.has(owner) || !navigator.onLine) return;
  running.add(owner);
  const drain = async () => {
    const blocked = new Set<number>();
    for (const job of await pendingSnags(owner)) {
      if (!active() || !navigator.onLine) break;
      if (job.problem || blocked.has(job.list)) { blocked.add(job.list); continue; }
      try { await deliver(job, active); }
      catch (error) {
        const response = (error as { response?: { status: number; data?: { message?: string } } }).response;
        if (!response || response.status >= 500 || response.status === 429 || response.status === 401) break;
        job.problem = String(response.data?.message || "Server rejected this action.");
        await save(job);
      }
      if (job.problem) blocked.add(job.list);
      notify();
    }
  };
  try {
    if (navigator.locks) await navigator.locks.request("setu-snags-" + owner, drain);
    else await drain();
  } finally { running.delete(owner); }
}
