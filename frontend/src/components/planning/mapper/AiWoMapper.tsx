import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Copy,
  ListTree,
  Clock,
  Play,
  Pause,
  X,
} from "lucide-react";
import ScheduleTreePanel from "./ScheduleTreePanel";
import api from "../../../api/axios";
import "./ai-wo-mapper.css";

type Location = {
  tower: string | null;
  floor: string | null;
  towerKey?: string | null;
  floorKey?: string | null;
  floorKeys?: string[];
  floorRange?: string;
  block?: string | null;
  blockKey?: string | null;
  unit?: string | null;
  unitKey?: string | null;
  towerWide?: boolean;
  conflict?: boolean;
};
type Candidate = {
  possibleMeasurements?: number[];
  id: number;
  code: string;
  name: string;
  path: string;
  location: Location;
  wbsNodeId?: number;
  compatibility?: string;
  score?: number;
  hasWoLink?: boolean;
};
type Source = {
  reviewOptions?: number[];
  bulkTargetId?: number;
  id: number;
  description: string;
  path: string;
  boq: string;
  measurement: string;
  location: Location;
  allocated: number;
  mapped: number;
  remaining: number;
  uom: string;
  vendor: string;
  workOrder: string;
  eligible: boolean;
  reason: string;
  existing: { activityId: number; quantity: number }[];
};
type TraceEvent = { at: string; stage: string; message: string };
type BlockRun = {
  parentSearch?: boolean;
  scopeLabel: string;
  retry: boolean;
  id: string;
  blockKey: string;
  blockName: string;
  state: "RUNNING" | "PAUSING" | "PAUSED" | "COMPLETED" | "FAILED";
  total: number;
  processed: number;
  pending: number;
  highConfidence: number;
  recommendations: number;
  scopeOnly?: number;
  noCandidates?: number;
  noTarget?: number;
  deferred: number;
  skipped: number;
  batches: number;
  batchSize: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  providerCalls: number;
  unknownTokens: number;
  unknownCost: number;
  canControl: boolean;
  error: string | null;
  events: TraceEvent[];
};
type QueueItem = {
  workOrderItemId: number;
  activityId: number | null;
  status: "PROPOSED" | "DEFERRED";
  reason: string;
  origin: "AI" | "LEARNED" | "MANUAL" | "REFERENCE";
  updatedAt: string;
};
type Catalog = {
  sources: Source[];
  candidates: Candidate[];
  wbsNodes?: {
    id: number;
    parentId: number | null;
    wbsCode: string;
    wbsName: string;
  }[];
  queue: QueueItem[];
  limits: {
    enabled: boolean;
    maxRows: number;
    maxCandidates: number;
    maxInputChars: number;
    maxOutputTokens: number;
  };
  job?: {
    ready: boolean;
    issue: string | null;
    model: string | null;
    provider: string | null;
    keyConfigured: boolean;
    outputLimit: number;
    modelMaxTokens: number | null;
  };
  summary?: {
    eligible: number;
    locatedCandidates: number;
    blocked: Record<string, number>;
  };
};
type Review = {
  source: Source;
  choices: Candidate[];
  activityId: number | null;
  reason: string;
  origin?: QueueItem["origin"];
  quantity: number;
  approved: boolean;
  reviewReason: string;
  highConfidence?: boolean;
};
type QueueView =
  | "NEW"
  | "CONFIDENT"
  | "RECOMMENDED"
  | "SCOPE_ONLY"
  | "DEFERRED"
  | "ALL";
const queueCategory = (q: QueueItem | undefined, source: Source): Exclude<QueueView, "ALL"> =>
  !q
    ? "NEW"
    : q.status === "DEFERRED"
      ? "DEFERRED"
      : q.origin === "LEARNED" && q.activityId && source.bulkTargetId === q.activityId
        ? "CONFIDENT"
        : q.activityId
          ? "RECOMMENDED"
          : "SCOPE_ONLY";
function reviewEvidence(reason: string) {
  return reason.replace(/^Parent suggestion: .*?Candidates: .*?\. (?=Saved mapping precedent:|Suggested scope:)/, "")
    .replace(/^Saved mapping precedent: [^.]*\. (?=Suggested scope:)/, "")
    .replace(/^Parent suggestion: Choose from the schedule tree\. Candidates: .*/, "No supported match. Rescan to check the current schedule.");
}
const err = (e: unknown) => {
  const error = e as {
    code?: string;
    response?: { status?: number; data?: { message?: string | string[] } };
  };
  const message = error.response?.data?.message;
  return Array.isArray(message)
    ? message.join("; ")
    : typeof message === "string"
      ? message
      : error.response?.status
        ? `Request failed (HTTP ${error.response.status}).`
        : error.code === "ECONNABORTED"
          ? "Request timed out. Check server logs."
          : "Could not reach SETU API. Check network and server.";
};
const silent = { headers: { "X-Setu-Silent-Loader": "true" } };
const locationText = (l: Location) =>
  [l.block, l.tower === l.block ? null : l.tower, l.floorRange || l.floor, l.unit]
    .filter(Boolean)
    .join(" / ") || "Unresolved location";
const qty = (n: number) =>
  n.toLocaleString("en-IN", { maximumFractionDigits: 3 });
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/^(tower|block|building|floor|level)\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^0+(?=\d)/, "");
const compatible = (a: Location, b: Location) =>
  !(
    a.conflict || b.conflict ||
    (b.floorKeys && (!a.floorKey || !b.floorKeys.includes(a.floorKey) || !!a.unitKey || !a.towerKey || a.towerKey !== b.towerKey)) ||
    (a.towerWide && ((!b.floorKey && !b.towerWide) || !a.towerKey || a.towerKey !== b.towerKey)) ||
    (a.unitKey && b.unitKey && a.unitKey !== b.unitKey) ||
    (a.blockKey && b.blockKey && a.blockKey !== b.blockKey) ||
    (a.towerKey && b.towerKey && a.towerKey !== b.towerKey) ||
    (a.floorKey && b.floorKey && a.floorKey !== b.floorKey) ||
    (a.tower && b.tower && norm(a.tower) !== norm(b.tower)) ||
    (a.floor && b.floor && norm(a.floor) !== norm(b.floor))
  );
const known = (a: Location, b: Location) =>
  !!a.tower &&
  !!b.tower &&
  !!a.floor && !!b.floor && !!a.unitKey === !!b.unitKey;

export default function AiWoMapper({
  projectId,
  onMapped,
}: {
  projectId: number;
  onMapped: () => void;
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [selected, setSelected] = useState<number[]>([]),
    [reviews, setReviews] = useState<Review[]>([]);
  const [search, setSearch] = useState(""),
    [block, setBlock] = useState(""),
    [tower, setTower] = useState(""),
    [floor, setFloor] = useState(""),
    [wo, setWo] = useState(""),
    [page, setPage] = useState(0),
    [onlyOpen, setOnlyOpen] = useState(true),
    [localBusy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [usage, setUsage] = useState<{
      model: string;
      tokens: number | null;
      inputChars: number;
    } | null>(null);
  const [events, setEvents] = useState<TraceEvent[]>([]),
    [consoleOpen, setConsoleOpen] = useState(false),
    [requestId, setRequestId] = useState(""),
    [runningRequest, setRunningRequest] = useState("");
  const [queueView, setQueueView] = useState<QueueView>("ALL");
  const [blockRun, setBlockRun] = useState<BlockRun | null>(null);
  const [runControlBusy, setRunControlBusy] = useState(false);
  const [runConnectionError, setRunConnectionError] = useState(false);
  const autoActive =
    blockRun?.state === "RUNNING" || blockRun?.state === "PAUSING";
  const busy = localBusy || autoActive || runControlBusy;
  const [reviewView, setReviewView] = useState<
    "ALL" | "CONFIDENT" | "RECOMMENDED"
  >("ALL");
  const [reviewPage, setReviewPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [picker, setPicker] = useState<{
    id: number;
    activityId: number | null;
  } | null>(null);
  const [treeSelection, setTreeSelection] = useState<Candidate[]>([]);
  const append = (stage: string, message: string) =>
    setEvents((old) =>
      [...old, { at: new Date().toISOString(), stage, message }].slice(-150),
    );
  const path = `/planning/${projectId}/wo-mapper/ai`;
  const load = async () => {
    setBusy(true);
    try {
      const { data } = await api.get<Catalog>(`${path}/catalog`, silent);
      setCatalog(data);
      setSelected([]);
      setReviews([]);
      append(
        "CATALOG",
        `${data.sources.length} measurements; ${data.summary?.eligible ?? data.sources.filter((s) => s.eligible).length} available; ${data.candidates.length} activities.`,
      );
      if (data.job?.issue) append("CONFIG", data.job.issue);
      else if (data.job)
        append(
          "CONFIG",
          `${data.job.provider} / ${data.job.model}; output limit ${data.job.outputLimit}.`,
        );
      for (const [reason, count] of Object.entries(data.summary?.blocked || {}))
        append("FILTER", `${count}: ${reason}`);
    } catch (e) {
      setMessage(err(e));
      append("ERROR", err(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
  }, [projectId]);
  const sources = catalog?.sources || [],
    candidates = catalog?.candidates || [],
    limit = catalog?.limits.maxRows || 12;
  const queueById = useMemo(
    () => new Map((catalog?.queue || []).map((q) => [q.workOrderItemId, q])),
    [catalog?.queue],
  );
  const reviewPanel = useRef<HTMLElement>(null);
  const scopedSources = useMemo(
    () =>
      sources.filter(
        (s) =>
          (!block || s.location.blockKey === block) &&
          (!tower || s.location.towerKey === tower) &&
          (!floor || s.location.floorKey === floor) &&
          (!wo || s.workOrder === wo),
      ),
    [sources, block, tower, floor, wo],
  );
  const runItems = scopedSources.filter(s => s.eligible && !s.existing.length && !s.mapped);
  const pending = runItems.filter(s => !queueById.has(s.id)).length;
  const towerLocation = sources.find(s => s.location.towerKey === tower)?.location;
  const scopeLabel = [towerLocation?.block, towerLocation?.tower,
    floor ? sources.find(s => s.location.floorKey === floor)?.location.floor : "All floors", wo]
    .filter(Boolean).join(" / ");
  const scopedActivityCounts = useMemo(() => {
    const linked = new Set(
      sources.flatMap((s) => s.existing.map((e) => e.activityId)),
    );
    const scoped = candidates.filter(
      (c) =>
        (!block || c.location.blockKey === block) &&
        (!tower || c.location.towerKey === tower) &&
        (!floor || c.location.floorKey === floor || c.location.floorKeys?.includes(floor)),
    );
    const unmatched = scoped.filter((c) => !(c.hasWoLink ?? linked.has(c.id)));
    return {
      total: scoped.length,
      unmatched,
      unlinked: unmatched.length,
    };
  }, [sources, candidates, block, tower, floor]);
  const proposalsByActivity = useMemo(() => {
    const results = new Map<number, number[]>();
    for (const source of scopedSources) {
      const q = queueById.get(source.id);
      if (!source.eligible || q?.status !== "PROPOSED" || !q.activityId) continue;
      const list = results.get(q.activityId) || [];
      list.push(source.id);
      results.set(q.activityId, list);
    }
    return results;
  }, [scopedSources, queueById]);
  const queueCounts = useMemo(
    () =>
      scopedSources
        .filter((s) => s.eligible && !s.existing.length && !s.mapped)
        .reduce(
          (acc, s) => {
            const status = queueCategory(queueById.get(s.id), s);
            acc[status]++;
            return acc;
          },
          { NEW: 0, CONFIDENT: 0, RECOMMENDED: 0, SCOPE_ONLY: 0, DEFERRED: 0 },
        ),
    [scopedSources, queueById],
  );
  const filtered = useMemo(
    () =>
      scopedSources
        .filter(
          (s) =>
            (!onlyOpen || (s.eligible && !s.existing.length && !s.mapped)) &&
            (queueView === "ALL" ||
              queueCategory(queueById.get(s.id), s) === queueView) &&
            (!search ||
              `${s.description} ${s.path} ${s.boq} ${s.measurement} ${s.workOrder} ${s.vendor}`
                .toLowerCase()
                .includes(search.toLowerCase())),
        )
        .sort(
          (a, b) =>
            Number(queueById.get(a.id)?.status === "DEFERRED") -
              Number(queueById.get(b.id)?.status === "DEFERRED") ||
            (a.location.tower || "").localeCompare(
              b.location.tower || "",
              undefined,
              { numeric: true },
            ) ||
            (a.location.floor || "").localeCompare(
              b.location.floor || "",
              undefined,
              { numeric: true },
            ) ||
            a.id - b.id,
        ),
    [scopedSources, onlyOpen, search, queueView, queueById],
  );
  const refreshLimits = async () => {
    const { data } = await api.get<Pick<Catalog, "limits" | "job" | "queue">>(
      `${path}/limits`,
      silent,
    );
    setCatalog((old) => (old ? { ...old, ...data } : old));
    return data;
  };
  useEffect(() => {
    let alive = true;
    let polling = false;
    let seen = "";
    let lastState = "";
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const { data } = await api.get<BlockRun | null>(`${path}/block-run`, {
          ...silent,
          timeout: 15000,
        });
        if (!alive) return;
        setRunConnectionError(false);
        setBlockRun(data);
        if (!data) return;
        const stamp = `${data.id}:${data.batches}:${data.state}`;
        const active = data.state === "RUNNING" || data.state === "PAUSING";
        if (
          active ||
          (seen !== stamp && lastState !== "") ||
          (!seen && data.state !== "COMPLETED")
        ) {
          setEvents(data.events);
          setRequestId(data.id);
        }
        if (seen !== stamp) {
          const refreshed = await api.get<
            Pick<Catalog, "limits" | "job" | "queue">
          >(`${path}/limits`, silent);
          if (alive) {
            seen = stamp;
            lastState = data.state;
            setCatalog((old) => (old ? { ...old, ...refreshed.data } : old));
          }
        }
      } catch {
        if (alive) setRunConnectionError(true);
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [path]);
  const startAuto = async (retryIds?: number[], parentSearch = false) => {
    if (!tower || !(retryIds?.length ?? pending)) return;
    if (
      blockRun &&
      ["PAUSED", "FAILED"].includes(blockRun.state) &&
      !confirm(
        "Replace the paused run? Its saved proposals will remain, but its usage totals and remaining-run history will be replaced.",
      )
    )
      return;
    if (
      !confirm(
        `${retryIds ? "Retry " + retryIds.length + " selected" : "Run " + pending + " new"} measurements in ${scopeLabel}? AI charges may apply. No links will be saved automatically.`,
      )
    )
      return;
    setRunControlBusy(true);
    try {
      const { data } = await api.post<BlockRun>(
        `${path}/block-run`,
        { blockKey: block, towerKey: tower, floorKey: floor, workOrder: wo, retryIds, parentSearch },
        silent,
      );
      setBlockRun(data);
      if (parentSearch) { setQueueView("ALL"); setPage(0); }
      setEvents(data.events);
      setRequestId(data.id);
      setConsoleOpen(false);
      setSelected([]);
      setMessage("");
    } catch (e) {
      setMessage(err(e));
    } finally {
      setRunControlBusy(false);
    }
  };
  const controlAuto = async (action: "pause" | "resume") => {
    if (!blockRun) return;
    if (
      action === "resume" &&
      blockRun.state === "FAILED" &&
      !confirm(
        "Resume the remaining queue? The failed batch may have incurred provider charges and will be retried explicitly.",
      )
    )
      return;
    setRunControlBusy(true);
    try {
      const { data } = await api.post<BlockRun>(
        `${path}/block-run/${blockRun.id}/control`,
        { action },
        silent,
      );
      setBlockRun(data);
      setEvents(data.events);
      setMessage("");
    } catch (e) {
      setMessage(err(e));
    } finally {
      setRunControlBusy(false);
    }
  };
  useEffect(() => {
    const refresh = () => {
      void refreshLimits().catch(() => {});
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("setu-ai-job-saved", refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("setu-ai-job-saved", refresh);
      window.clearInterval(timer);
    };
  }, [projectId]);
  const current = Math.min(
      page,
      Math.max(0, Math.ceil(filtered.length / pageSize) - 1),
    ),
    visible = filtered.slice(current * pageSize, (current + 1) * pageSize);
  const toggle = (id: number) =>
    setSelected((old) =>
      old.includes(id)
        ? old.filter((x) => x !== id)
        : old.length < pageSize
          ? [...old, id]
          : old,
    );
  useEffect(() => {
    if (!runningRequest) return;
    let active = true;
    const poll = async () => {
      try {
        const { data } = await api.get<TraceEvent[]>(
          `${path}/trace/${runningRequest}`,
          silent,
        );
        if (active && Array.isArray(data) && data.length) setEvents(data);
      } catch {
        /* Final request will report the error. */
      }
    };
    const timer = window.setInterval(poll, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [runningRequest, path]);
  const optionRows = filtered.filter(s => queueById.get(s.id)?.status === "PROPOSED" && !queueById.get(s.id)?.activityId);
  const [showLocation, setShowLocation] = useState<number | null>(null);
  const openReview = (
    ids: number[],
    bulk: "CONFIDENT" | "RECOMMENDED" | false = false,
  ) => {
    if (
      reviews.some((r) => r.approved) &&
      !confirm("Replace current review selections?")
    )
      return;
    const sourceMap = new Map(sources.map((s) => [s.id, s]));
    const candidateMap = new Map(candidates.map((c) => [c.id, c]));
    const rows = ids.flatMap((id) => {
      const source = sourceMap.get(id);
      const q = queueById.get(id);
      if (!source?.eligible) return [];
      const target = q?.activityId ? candidateMap.get(q.activityId) : undefined;
      const activityId =
        target &&
        (compatible(source.location, target.location) || source.location.towerWide) &&
        !source.existing.some((e) => e.activityId === target.id)
          ? target.id
          : null;
      const highConfidence = !!activityId && queueCategory(q, source) === "CONFIDENT";
      if (
        bulk &&
        (bulk === "CONFIDENT" ? !highConfidence : highConfidence)
      )
        return [];
      return [
        {
          source,
          choices: [],
          activityId,
          reason: q?.reason || "Manual review",
          origin: q?.origin,
          quantity: source.location.towerWide ? 0 : source.remaining,
          approved:
            bulk === "CONFIDENT" && !!target && known(source.location, target.location),
          highConfidence,
          reviewReason: "",
        },
      ];
    });
    setReviews(rows);
    requestAnimationFrame(() => {
      reviewPanel.current?.focus({ preventScroll: true });
      reviewPanel.current?.scrollIntoView({ block: "center" });
    });
    setReviewView(bulk || "ALL");
    setReviewPage(0);
    setSelected([]);
    setUsage(null);
  };
  const discoverConfident = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ count: number; queue: QueueItem[] }>(
        `${path}/discover-confident`,
        { blockKey: block, towerKey: tower, floorKey: floor, workOrder: wo },
        { ...silent, timeout: 180000 },
      );
      setCatalog((old) => (old ? { ...old, queue: data.queue } : old));
      setQueueView("CONFIDENT");
      setSelected([]);
      setPage(0);
      setMessage(
        `${data.count} verified high-confidence proposals found. No AI tokens used.`,
      );
      append(
        "LEARNED",
        `Verified ${data.count} high-confidence proposals without an AI request.`,
      );
    } catch (e) {
      setMessage(err(e));
      append("ERROR", err(e));
    } finally {
      setBusy(false);
    }
  };
  const resolveRecommendations = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ count: number; queue: QueueItem[] }>(
        `${path}/resolve-recommendations`,
        { blockKey: block, towerKey: tower, floorKey: floor, workOrder: wo },
        { ...silent, timeout: 180000 },
      );
      const refreshed = await api.get<Catalog>(`${path}/catalog`, silent);
      setCatalog(refreshed.data);
      setQueueView(data.count ? "RECOMMENDED" : "SCOPE_ONLY");
      setSelected([]);
      setPage(0);
      setMessage(
        `${data.count} scope suggestions resolved to schedule activities. No AI tokens used. Unmatched scopes remain in Needs activity.`,
      );
    } catch (e) {
      setMessage(err(e));
    } finally {
      setBusy(false);
    }
  };
  const queueAction = async (ids: number[], action: "defer") => {
    if (!ids.length) return;
    setBusy(true);
    try {
      const { data } = await api.post<QueueItem[]>(
        `${path}/queue`,
        { ids, action },
        silent,
      );
      setCatalog((old) => (old ? { ...old, queue: data } : old));
      setReviews((old) => old.filter((r) => !ids.includes(r.source.id)));
      setSelected((old) => old.filter((id) => !ids.includes(id)));
      setMessage(`${ids.length} moved to deferred queue.`);
    } catch (e) {
      setMessage(err(e));
    } finally {
      setBusy(false);
    }
  };
  const suggest = async () => {
    if (
      reviews.some((r) => r.approved) &&
      !confirm("Replace current review selections?")
    )
      return;
    const id =
      globalThis.crypto?.randomUUID?.() ||
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setRequestId(id);
    setRunningRequest(id);
    setBusy(true);
    setMessage("");
    setUsage(null);
    setEvents([
      {
        at: new Date().toISOString(),
        stage: "START",
        message: `Submitting ${selected.length} measurements to SETU.`,
      },
    ]);
    setConsoleOpen(true);
    try {
      const latest = await refreshLimits();
      if (selected.length > latest.limits.maxRows) {
        setMessage(
          `Saved limit is now ${latest.limits.maxRows}. Select a smaller batch.`,
        );
        return;
      }
      const { data } = await api.post(
        `${path}/suggest`,
        { ids: selected, requestId: id },
        { ...silent, timeout: 240000 },
      );
      setCatalog((old) =>
        old ? { ...old, queue: data.queue || old.queue } : old,
      );
      setReviews(
        data.rows.map(
          (r: Omit<Review, "quantity" | "approved" | "reviewReason">) => ({
            ...r,
            quantity: r.source.location.towerWide ? 0 : r.source.remaining,
            approved: false,
            highConfidence: r.origin === "LEARNED" && !!r.activityId && r.source.bulkTargetId === r.activityId,
            reviewReason: "",
          }),
        ),
      );
      setSelected([]);
      setReviewView("ALL");
      setReviewPage(0);
      setUsage({
        model: data.model,
        tokens: data.tokens,
        inputChars: data.inputChars,
      });
      if (Array.isArray(data.trace)) setEvents(data.trace);
      else append("REVIEW", `${data.rows.length} rows returned.`);
      const deferredIds = new Set(
        ((data.queue as QueueItem[]) || [])
          .filter((q) => q.status === "DEFERRED")
          .map((q) => q.workOrderItemId),
      );
      const skipped = data.rows.filter((r: Review) =>
        deferredIds.has(r.source.id),
      ).length;
      if (skipped)
        setMessage(
          `${skipped} unresolved measurements saved to the deferred queue.`,
        );
    } catch (e) {
      setMessage(err(e));
      const trace = (e as { response?: { data?: { trace?: TraceEvent[] } } })
        .response?.data?.trace;
      if (Array.isArray(trace)) setEvents(trace);
      else append("ERROR", err(e));
    } finally {
      setRunningRequest("");
      setBusy(false);
    }
  };
  const patch = (id: number, p: Partial<Review>) =>
    setReviews((old) =>
      old.map((r) => (r.source.id === id ? { ...r, ...p } : r)),
    );
  const candidateById = useMemo(
    () => new Map(candidates.map((c) => [c.id, c])),
    [candidates],
  );
  const bulkEligible = (r: Review) => {
    const a = candidateById.get(r.activityId || 0);
    const q = queueById.get(r.source.id);
    const l = r.source.location;
    return !!a && q?.status === "PROPOSED" && q.activityId === a.id &&
      !q.reason?.startsWith("Parent suggestion:") && !q.reason?.startsWith("SETU package for review:") && !l.towerWide &&
      !!l.floorKey && l.floorKey === a.location.floorKey && !!l.towerKey &&
      l.towerKey === a.location.towerKey && known(l, a.location) && compatible(l, a.location) &&
      !r.source.existing.length && !r.source.mapped && r.quantity > 0 && r.quantity <= r.source.remaining;
  };
  const valid = (r: Review) => {
    const a = r.activityId ? candidateById.get(r.activityId) : undefined;
    return (
      r.source.eligible &&
      !!a &&
      compatible(r.source.location, a.location) &&
      !r.source.existing.some((e) => e.activityId === a.id) &&
      r.quantity > 0 &&
      r.quantity <= r.source.remaining &&
      (r.highConfidence || !!r.reviewReason.trim())
    );
  };
  const approved = reviews.filter((r) => r.approved && valid(r));
  const displayedReviews = reviews.filter(
    (r) =>
      reviewView === "ALL" ||
      (reviewView === "CONFIDENT" ? r.highConfidence : !r.highConfidence),
  );
  const reviewCurrent = Math.min(
    reviewPage,
    Math.max(0, Math.ceil(displayedReviews.length / pageSize) - 1),
  );
  const confirmMappings = async () => {
    const saving = approved;
    if (approved.length > 5000) {
      setMessage("Confirm up to 5000 reviewed links at a time.");
      return;
    }
    if (
      !approved.length ||
      !confirm(
        `Save ${saving.length} verified links? Existing allocations will be rechecked.`,
      )
    )
      return;
    setBusy(true);
    setMessage("Saving verified links...");
    let savedCount = 0;
    append(
      "CONFIRM",
      `Checking ${approved.length} reviewed links against current allocations.`,
    );
    try {
      for (let offset = 0; offset < saving.length; offset += 100) {
        const batch = saving.slice(offset, offset + 100);
        const { data } = await api.post(
          `${path}/confirm`,
          {
            rows: batch.map((r) => ({
              workOrderItemId: r.source.id,
              activityId: r.activityId,
              quantity: r.quantity,
              expectedRemaining: r.source.remaining,
              reason: r.reviewReason || r.reason,
              highConfidence: !!r.highConfidence,
              verified: r.approved,
              bulkRecommendation: !r.highConfidence && bulkEligible(r),
              expectedPath: candidateById.get(r.activityId!)?.path,
              expectedLocation: JSON.stringify(candidateById.get(r.activityId!)?.location),
              expectedSource: JSON.stringify([r.source.description, r.source.path, r.source.boq, r.source.measurement, r.source.uom, r.source.location]),
            })),
          },
          { ...silent, timeout: 120000 },
        );
        savedCount += data.created;
        const committed = new Set(batch.map((r) => r.source.id));
        setReviews((old) => old.filter((r) => !committed.has(r.source.id)));
        append("SAVED", `${savedCount}/${saving.length} links committed.`);
      }
      setMessage(`${savedCount} links saved.`);
      onMapped();
      const refreshed = await api.get<Catalog>(`${path}/catalog`, silent);
      setCatalog(refreshed.data);
      setReviews((old) =>
        old.filter((r) => !saving.some((a) => a.source.id === r.source.id)),
      );
      setSelected([]);
    } catch (e) {
      setMessage(
        `${savedCount ? `${savedCount} links already saved. ` : ""}${err(e)} Refresh before retrying remaining links.`,
      );
      append("ERROR", err(e));
      if (savedCount) {
        onMapped();
        try {
          const refreshed = await api.get<Catalog>(`${path}/catalog`, silent);
          setCatalog(refreshed.data);
        } catch {
          /* Keep the remaining review selections. */
        }
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wam-root">
      <header className="wam-heading">
        <div>
          <h2>Map using AI</h2>
          <small>
            {sources.length.toLocaleString("en-IN")} measurements ·{" "}
            {candidates.length.toLocaleString("en-IN")} schedule activities
          </small>
        </div>
        <button
          disabled={busy}
          onClick={() => {
            if (!reviews.length || confirm("Discard the current review?"))
              void load();
          }}
        >
          <RefreshCw size={15} /> Refresh
        </button>
      </header>
      {message && (
        <p role="status" className="wam-notice">
          {message}
        </p>
      )}
      {catalog && !catalog.limits.enabled && (
        <p className="wam-notice">
          AI mapping is disabled. Enable the dedicated WO mapping job in AI
          Admin / Job Routing.
        </p>
      )}
      {catalog?.job && (
        <div className="wam-readiness">
          <strong>{catalog.job.ready ? "AI ready" : "AI not ready"}</strong>
          <span>{catalog.job.model || "No model selected"}</span>
          <span>
            {catalog.job.issue ||
              `Rows: ${limit} · Effective output: ${catalog.job.outputLimit} tokens (job ${catalog.limits.maxOutputTokens}, model ${catalog.job.modelMaxTokens ?? "unknown"})`}
          </span>
        </div>
      )}
      <section
        className="wam-panel wam-auto-run"
        aria-label="Mapping run"
      >
        <div className="wam-section-head">
          <h3>Mapping run</h3>
          {blockRun?.state === "RUNNING" && (
            <button
              disabled={!blockRun.canControl || runControlBusy}
              onClick={() => void controlAuto("pause")}
            >
              <Pause size={15} /> Pause
            </button>
          )}
          {blockRun && ["PAUSED", "FAILED"].includes(blockRun.state) && (
            <button
              disabled={
                !blockRun.canControl ||
                localBusy ||
                runControlBusy ||
                runConnectionError
              }
              onClick={() => void controlAuto("resume")}
            >
              <Play size={15} /> Resume
            </button>
          )}
        </div>
        {runConnectionError && (
          <p className="wam-notice" role="status">
            Could not refresh run status. The server may still be working.
            Reconnecting...
          </p>
        )}
        {blockRun && (
          <div className="wam-auto-body">
            <div className="wam-auto-status">
              <strong>{blockRun.parentSearch ? "Parent search" : blockRun.retry ? "Retry" : "Run"}: {blockRun.scopeLabel}</strong>
              <span className="wam-auto-state">
                {blockRun.state === "PAUSING"
                  ? "Pausing after current batch"
                  : blockRun.state === "FAILED"
                    ? "Paused on error"
                    : blockRun.state
                        .toLowerCase()
                        .replace(/^./, (c) => c.toUpperCase())}
              </span>
              <span>
                {blockRun.processed.toLocaleString("en-IN")} /{" "}
                {blockRun.total.toLocaleString("en-IN")} processed
              </span>
              <strong>
                {blockRun.total
                  ? Math.round((blockRun.processed / blockRun.total) * 100)
                  : 100}
                %
              </strong>
            </div>
            <progress
              max={Math.max(1, blockRun.total)}
              value={blockRun.total ? blockRun.processed : 1}
              aria-label="Block mapping progress"
            />
            <div className="wam-auto-metrics">
              <div>
                <small>Remaining</small>
                <strong>{blockRun.pending}</strong>
              </div>
              <div>
                <small>High confidence</small>
                <strong>{blockRun.highConfidence}</strong>
              </div>
              <div>
                <small>Recommendations</small>
                <strong>{blockRun.recommendations}</strong>
              </div>
              <div>
                <small>Needs activity</small>
                <strong>{blockRun.scopeOnly ?? 0}</strong>
                {blockRun.parentSearch && blockRun.noCandidates !== undefined && (
                  <small>{blockRun.noCandidates} no candidates · {blockRun.noTarget} no match</small>
                )}
              </div>
              <div>
                <small>Deferred</small>
                <strong>{blockRun.deferred}</strong>
              </div>
              <div>
                <small>Skipped / changed</small>
                <strong>{blockRun.skipped}</strong>
              </div>
              <div>
                <small>Batches completed</small>
                <strong>{blockRun.batches}</strong>
              </div>
              <div>
                <small>Provider requests</small>
                <strong>{blockRun.providerCalls}</strong>
              </div>
              <div>
                <small>Reported tokens</small>
                <strong>
                  {blockRun.tokens.toLocaleString("en-IN")}
                  {blockRun.unknownTokens ? " + unknown" : ""}
                </strong>
              </div>
              <div>
                <small>Reported cost (USD)</small>
                <strong>
                  ${blockRun.costUsd.toFixed(6)}
                  {blockRun.unknownCost ? " + unknown" : ""}
                </strong>
              </div>
            </div>
            <div className="wam-auto-details">
              <span>Input: {blockRun.inputTokens.toLocaleString("en-IN")}</span>
              <span>
                Output: {blockRun.outputTokens.toLocaleString("en-IN")}
              </span>
              <span>
                Reasoning (included in output):{" "}
                {blockRun.reasoningTokens.toLocaleString("en-IN")}
              </span>
              {blockRun.batchSize > 0 && (
                <span>Current batch: {blockRun.batchSize} measurements</span>
              )}
            </div>
            {blockRun.error && (
              <p role="alert" className="wam-warning">
                {blockRun.error}
              </p>
            )}
            {blockRun.state === "COMPLETED" && (
              <span>
                Proposals saved to the review queues. No quantity links have
                been confirmed.
              </span>
            )}
          </div>
        )}
      </section>
      <section className="wam-panel wam-console">
        <div className="wam-section-head">
          <h3>
            <Terminal size={15} /> AI console
          </h3>
          <span>
            {runningRequest || autoActive
              ? "Running"
              : busy
                ? "Working"
                : "Idle"}
          </span>
          {requestId && (
            <small title={requestId}>Request {requestId.slice(0, 8)}</small>
          )}
          <button
            onClick={() => {
              const report = [
                `Request: ${requestId || "-"}`,
                ...events.map((e) => `${e.at} ${e.stage} ${e.message}`),
              ].join("\n");
              if (navigator.clipboard)
                void navigator.clipboard
                  .writeText(report)
                  .catch(() =>
                    setMessage(
                      "Clipboard unavailable. Select console text to copy.",
                    ),
                  );
              else
                setMessage(
                  "Clipboard unavailable. Select console text to copy.",
                );
            }}
          >
            <Copy size={14} /> Copy log
          </button>
          <button
            disabled={!!runningRequest || autoActive}
            onClick={() => setEvents([])}
          >
            Clear log
          </button>
          <button
            onClick={() => setConsoleOpen((v) => !v)}
            aria-expanded={consoleOpen}
          >
            {consoleOpen ? "Hide" : "Show"}
          </button>
        </div>
        {consoleOpen && (
          <div
            className="wam-console-body"
            role="log"
            aria-label="AI execution log"
          >
            {events.length ? (
              events.map((e, i) => (
                <div
                  key={`${e.at}-${i}`}
                  className={e.stage === "ERROR" ? "wam-console-error" : ""}
                >
                  <time>
                    {new Date(e.at).toLocaleTimeString("en-IN", {
                      hour12: false,
                    })}
                  </time>
                  <strong>{e.stage}</strong>
                  <span>{e.message}</span>
                </div>
              ))
            ) : (
              <p>No AI activity yet.</p>
            )}
          </div>
        )}
      </section>
      <nav className="wam-queue-tabs" aria-label="Mapping queue">
        {(
          [
            "NEW",
            "CONFIDENT",
            "RECOMMENDED",
            "SCOPE_ONLY",
            "DEFERRED",
            "ALL",
          ] as const
        ).map((status) => (
          <button
            key={status}
            aria-pressed={queueView === status}
            disabled={busy}
            onClick={() => {
              setQueueView(status);
              setPage(0);
              setSelected([]);
            }}
          >
            {status === "NEW"
              ? "New"
              : status === "CONFIDENT"
                ? "High confidence"
                : status === "RECOMMENDED"
                  ? "Recommendations"
                  : status === "SCOPE_ONLY"
                    ? "Needs activity"
                    : status === "DEFERRED"
                      ? "Deferred / manual"
                      : "All"}{" "}
            {status !== "ALL" && <strong>{queueCounts[status]}</strong>}
          </button>
        ))}
      </nav>
      <div className="wam-filters">
        <label>
          <span>Block</span>
          <select
            value={block}
            onChange={(e) => {
              setBlock(e.target.value);
              setTower("");
              setFloor("");
              setPage(0);
              setSelected([]);
            }}
          >
            <option value="">All blocks</option>
            {[
              ...new Map(
                sources
                  .filter((s) => s.location.blockKey)
                  .map((s) => [
                    s.location.blockKey!,
                    s.location.block || s.location.blockKey!,
                  ]),
              ).entries(),
            ].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Work order</span>
          <select
            value={wo}
            onChange={(e) => {
              setWo(e.target.value);
              setPage(0);
              setSelected([]);
            }}
          >
            <option value="">All work orders</option>
            {[...new Set(sources.map((s) => s.workOrder))].map((w) => (
              <option key={w}>{w}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Tower</span>
          <select
            value={tower}
            onChange={(e) => {
              setTower(e.target.value);
              setFloor("");
              setPage(0);
              setSelected([]);
            }}
          >
            <option value="">All towers</option>
            {[
              ...new Map(
                sources
                  .filter(
                    (s) =>
                      (!block || s.location.blockKey === block) &&
                      s.location.towerKey && s.location.tower !== s.location.block,
                  )
                  .map((s) => [
                    s.location.towerKey!,
                    s.location.tower || s.location.towerKey!,
                  ]),
              ).entries(),
            ].map(([id, t]) => (
              <option key={id} value={id}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Floor</span>
          <select
            value={floor}
            disabled={!tower}
            onChange={(e) => {
              setFloor(e.target.value);
              setPage(0);
              setSelected([]);
            }}
          >
            <option value="">All floors</option>
            {[
              ...new Map(
                sources
                  .filter(
                    (s) =>
                      (!block || s.location.blockKey === block) &&
                      (!tower || s.location.towerKey === tower),
                  )
                  .filter(s => s.location.floorKey && s.location.floor)
                  .map(s => [s.location.floorKey!, s.location.floor!] as const),
              ).entries(),
            ]
              .sort((a, b) =>
                a[1].localeCompare(b[1], undefined, { numeric: true }),
              )
              .map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
          </select>
        </label>
        <label>
          <span>Search measurements</span>
          <div className="wam-search">
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setSelected([]);
                setPage(0);
              }}
            />
          </div>
        </label>
        <label className="wam-check">
          <input
            type="checkbox"
            checked={onlyOpen}
            onChange={(e) => {
              setOnlyOpen(e.target.checked);
              setSelected([]);
              setPage(0);
            }}
          />{" "}
          Available only
        </label>
      </div>
      <div className="wam-section-head">
        <strong>{tower ? scopeLabel : "Select a tower to run AI"}</strong>
        <button className="wam-primary" disabled={busy || runConnectionError || !tower || !pending || !catalog?.job?.ready}
          onClick={() => void startAuto()}><Play size={15} /> Run new items ({tower ? pending : 0})</button>
      </div>
      <div className="wam-readiness">
        <strong>
          {runItems.length} unmapped
          measurements
        </strong>
        <span>
          {scopedSources.filter(s => s.remaining > 0 && (s.existing.length || s.mapped)).length} partly linked
        </span>
        <span>
          {scopedSources.filter((s) => s.remaining > 0 && !s.eligible).length}{" "}
          blocked
        </span>
        <span>
          {
            scopedSources.filter((s) => s.remaining === 0 && s.mapped > 0)
              .length
          }{" "}
          fully linked
        </span>
        <span>
          {scopedActivityCounts.unlinked}/{scopedActivityCounts.total} schedule
          activities without WO links (location scope)
        </span>
        <span>{queueCounts.CONFIDENT} high-confidence proposals</span>
      </div>
      <details className="wam-panel">
        <summary className="wam-section-head">Schedule activities without WO links ({scopedActivityCounts.unlinked})</summary>
        <div className="wam-scroll wam-source-scroll">
          <table>
            <thead><tr><th>Location</th><th>Activity</th><th>WBS</th><th>Proposed measurement IDs</th></tr></thead>
            <tbody>{scopedActivityCounts.unmatched.map(c => (
              <tr key={c.id}>
                <td>{locationText(c.location)}{c.location.conflict && <small>Conflicting locations</small>}</td>
                <td>{c.code} · {c.name}</td><td>{c.path}</td>
                <td>{proposalsByActivity.get(c.id)?.join(", ") || "No proposal"}
                  {c.possibleMeasurements?.length && <small>Check WO items: {c.possibleMeasurements.join(", ")}</small>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </details>
      <section className="wam-panel">
        <div className="wam-section-head">
          <h3>{queueView === "RECOMMENDED" ? "Recommendations" : "WO measurements"}</h3>
          <span>
            {selected.length}/{pageSize} selected
          </span>
          <label>Rows per page <select aria-label="Rows per page" value={pageSize} disabled={busy}
            onChange={e => {
              const size = Number(e.target.value);
              setPageSize(size);
              setPage(0);
              setReviewPage(0);
              setSelected(old => old.slice(0, size));
            }}>
            <option value={50}>50</option><option value={100}>100</option>
          </select></label>
          <button
            disabled={busy || !tower || !runItems.length}
            onClick={() => void discoverConfident()}
          >
            <Search size={15} /> Find high-confidence links
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              try {
                const latest = await refreshLimits();
                const liveQueue = new Map(
                  (latest.queue || []).map((q) => [q.workOrderItemId, q]),
                );
                setPage(0);
                setSelected(
                  filtered
                    .filter(
                      (s) =>
                        s.eligible && !s.existing.length && !s.mapped &&
                        (queueView === "ALL"
                          ? !liveQueue.has(s.id)
                          : queueCategory(liveQueue.get(s.id), s) === queueView),
                    )
                    .slice(0, pageSize)
                    .map((s) => s.id),
                );
              } catch (e) {
                setMessage(err(e));
              }
            }}
          >
            Select batch
          </button>
          <button onClick={() => setSelected([])} disabled={busy}>
            Clear
          </button>
          {(queueView === "SCOPE_ONLY" || queueView === "ALL") && (
            <button className="wam-primary" disabled={busy || !optionRows.length}
              onClick={() => openReview(optionRows.map(s => s.id))}>
              <ListTree size={15} /> Review unmatched ({optionRows.length})
            </button>
          )}
          {queueView === "RECOMMENDED" && (
            <button className="wam-primary" disabled={busy || !filtered.length}
              onClick={() => openReview(filtered.map(s => s.id), "RECOMMENDED")}>
              <ListTree size={15} /> Review all recommendations ({filtered.length})
            </button>
          )}
          {queueView === "CONFIDENT" && (
            <button
              className="wam-primary"
              disabled={busy || !filtered.some((s) => s.eligible)}
              onClick={() =>
                openReview(
                  filtered.filter((s) => s.eligible).map((s) => s.id),
                  queueView,
                )
              }
            >
              <Check size={15} />{" "}
              Select all high confidence
            </button>
          )}
          {queueView === "SCOPE_ONLY" && (
            <button
              disabled={busy || !filtered.length}
              onClick={() => void resolveRecommendations()}
            >
              <Search size={15} /> Check new schedule activities
            </button>
          )}
          {(queueView === "NEW" || queueView === "ALL") && (
            <button className="wam-primary"
              disabled={busy || !selected.length || !catalog?.limits.enabled || catalog.job?.ready === false ||
                selected.some(id => queueById.has(id))}
              onClick={() => void suggest()}>
              <Sparkles size={15} /> Suggest links
            </button>
          )}
          <button
            disabled={busy || !selected.length}
            onClick={() => openReview(selected)}
          >
            <ListTree size={15} /> Review selected
          </button>
          <button
            disabled={busy || !selected.length}
            onClick={() => void queueAction(selected, "defer")}
          >
            <Clock size={15} /> Defer
          </button>
          {queueView === "SCOPE_ONLY" && (
            <button disabled={busy || !tower || !selected.length || runConnectionError || !catalog?.job?.ready}
              onClick={() => void startAuto(selected, true)}>
              <Sparkles size={15} /> Find parent activity ({selected.length})
            </button>
          )}
          {(queueView === "DEFERRED" || queueView === "SCOPE_ONLY") && (
            <button
              className="wam-primary"
              disabled={busy || !tower || !selected.length || runConnectionError || !catalog?.job?.ready}
              onClick={() => void startAuto(selected)}
            >
              <RefreshCw size={15} /> {queueView === "SCOPE_ONLY" ? "Rescan selected" : "Retry selected"} ({selected.length})
            </button>
          )}
        </div>
        <div className="wam-scroll wam-source-scroll">
          <table className="wam-measurements">
            <thead>
              <tr>
                <th></th>
                <th>Action</th>
                <th>WO / Vendor</th>
                <th>Quantity scope</th>
                <th>Location</th>
                <th>Suggested activity</th>
                <th>Allocated</th>
                <th>Already linked</th>
                <th>Available</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => (
                <tr key={s.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select measurement ${s.id}`}
                      checked={selected.includes(s.id)}
                      disabled={
                        busy ||
                        !s.eligible || !!s.existing.length || !!s.mapped ||
                        (!selected.includes(s.id) && selected.length >= pageSize)
                      }
                      onChange={() => toggle(s.id)}
                    />
                  </td>
                  <td>
                    {s.eligible && !s.existing.length && !s.mapped ? (
                      <button className="wam-primary" disabled={busy} onClick={() => openReview([s.id])}>
                        {queueById.get(s.id)?.activityId ? "Review & link" : "Choose activity"}
                      </button>
                    ) : s.existing.length || s.mapped ? "Linked" : "Blocked"}
                  </td>
                  <td>
                    {s.workOrder}
                    <small>{s.vendor}</small>
                  </td>
                  <td>
                    <strong>{s.description}</strong>
                    <small title={s.path}>{s.boq || s.path}</small>
                    {s.measurement && <small>{s.measurement}</small>}
                    {s.reason && (
                      <small className="wam-warning">{s.reason}</small>
                    )}
                    {queueById.get(s.id) && (
                      <small className="wam-warning">
                        {queueById.get(s.id)?.status === "DEFERRED"
                          ? "Deferred"
                          : "Awaiting review"}
                        : {reviewEvidence(queueById.get(s.id)?.reason || "")}
                      </small>
                    )}
                  </td>
                  <td>{locationText(s.location)}{s.location.towerWide && <small>Tower total · verify quantity</small>}</td>
                  <td>
                    {(() => {
                      const q = queueById.get(s.id);
                      const target = q?.activityId
                        ? candidateById.get(q.activityId)
                        : null;
                      return target ? (
                        <>
                          <strong>
                            {target.code} - {target.name}
                          </strong>
                          <small>{target.path}</small>
                        </>
                      ) : q?.status === "PROPOSED" ? (
                        <div>
                          <small>No AI match</small>
                          {s.reviewOptions?.length ? (
                            <button disabled={busy} onClick={() => openReview([s.id])}>
                              Review {s.reviewOptions.length} possible activities
                            </button>
                          ) : <small>No supported alternatives in this location</small>}
                        </div>
                      ) : (
                        "-"
                      );
                    })()}
                  </td>
                  <td>{qty(s.allocated)}</td>
                  <td>{qty(s.mapped)}</td>
                  <td>
                    <strong>{qty(s.remaining)}</strong>
                  </td>
                  <td>{s.uom}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && (
            <p className="wam-notice">
              {busy
                ? "Loading measurements..."
                : "No matching measurements. Disable Available only to inspect blocked rows."}
            </p>
          )}
        </div>
        <div className="wam-pager">
          <span>
            {filtered.length} matching · Page {current + 1}
          </span>
          <button disabled={!current} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          <button
            disabled={(current + 1) * pageSize >= filtered.length}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      </section>
      {reviews.length > 0 && <section className="wam-panel wam-review" ref={reviewPanel} tabIndex={-1}>
        <div className="wam-section-head">
          <h3>Review & link</h3>
          <button disabled={busy} onClick={() => setReviews([])}>Close review</button>
          {usage && (
            <span>
              {usage.model} · {usage.tokens ?? "Unknown"} tokens ·{" "}
              {usage.inputChars} input characters
            </span>
          )}
          <span>
            {approved.length}/{reviews.length} verified
          </span>
          <button
            disabled={busy || !displayedReviews.some(r => bulkEligible(r) || valid(r))}
            onClick={() => {
              const eligible = displayedReviews.filter(r => bulkEligible(r) || valid(r));
              if (!confirm(`Verify ${eligible.length} links across all review pages? Check each WBS, location and quantity. Rows missing required details will be skipped.`)) return;
              const ids = new Set(eligible.map(r => r.source.id));
              setReviews((old) =>
                old.map((r) =>
                  ids.has(r.source.id) ? { ...r, approved: true, reviewReason: r.reviewReason || "Scope, location and quantity verified in bulk" } : r,
                ),
              );
            }}
          >
            <Check size={15} /> Verify eligible links
          </button>
          <button
            disabled={busy || !approved.length}
            onClick={() =>
              setReviews((old) => old.map((r) => ({ ...r, approved: false })))
            }
          >
            Clear approvals
          </button>
          <button
            disabled={busy || !reviews.some((r) => !r.approved)}
            onClick={() =>
              void queueAction(
                reviews.filter((r) => !r.approved).map((r) => r.source.id),
                "defer",
              )
            }
          >
            Defer unapproved
          </button>
          <button
            className="wam-primary"
            disabled={busy || !approved.length}
            onClick={() => void confirmMappings()}
          >
            <Check size={16} /> {localBusy ? "Saving..." : reviews.length === 1 ? "Confirm link" : "Confirm links"}
          </button>
          {message && <span role="status" className="wam-review-status">{message}</span>}
        </div>
        <nav className="wam-queue-tabs" aria-label="Review confidence">
          {(["ALL", "CONFIDENT", "RECOMMENDED"] as const).map((mode) => (
            <button
              key={mode}
              aria-pressed={reviewView === mode}
              onClick={() => {
                setReviewView(mode);
                setReviewPage(0);
              }}
            >
              {mode === "ALL"
                ? "All results"
                : mode === "CONFIDENT"
                  ? "High confidence"
                  : "Recommendations"}{" "}
              {mode === "ALL"
                ? reviews.length
                : reviews.filter((r) =>
                    mode === "CONFIDENT" ? r.highConfidence : !r.highConfidence,
                  ).length}
            </button>
          ))}
        </nav>
        <div className="wam-scroll">
          <table>
            <thead>
              <tr>
                <th>Measurement / context</th>
                <th>Schedule activity and WBS</th>
                <th>Available / Link quantity</th>
                <th>AI evidence / review reason</th>
                <th>Approve</th>
              </tr>
            </thead>
            <tbody>
              {displayedReviews
                .slice(reviewCurrent * pageSize, (reviewCurrent + 1) * pageSize)
                .map((r) => {
                  const s = r.source,
                    a = r.activityId
                      ? candidateById.get(r.activityId)
                      : undefined;
                  return (
                    <tr key={s.id}>
                      <td>
                        <strong>{s.description}</strong>
                        <small>{s.path}</small>
                        <small>{s.boq}</small>
                        <small>{s.measurement}</small>
                        <strong>{locationText(s.location)}</strong>
                        {s.existing.length > 0 && (
                          <small>
                            Existing:{" "}
                            {s.existing
                              .map(
                                (e) =>
                                  `${candidates.find((c) => c.id === e.activityId)?.code || e.activityId}: ${qty(e.quantity)}`,
                              )
                              .join(", ")}
                          </small>
                        )}
                      </td>
                      <td>
                        <button
                          disabled={busy}
                          onClick={() => {
                            setTreeSelection(
                              candidates.filter(
                                (c) =>
                                  compatible(s.location, c.location) &&
                                  !s.existing.some(
                                    (e) => e.activityId === c.id,
                                  ),
                              ),
                            );
                            setPicker({ id: s.id, activityId: r.activityId });
                          }}
                          className="wam-tree-button"
                        >
                          <ListTree size={15} />
                          {a
                            ? `${a.code} - ${a.name}`
                            : "Choose from schedule tree"}
                        </button>
                        {!a && (
                          <div className="wam-options">
                            <button disabled={busy} onClick={() => setShowLocation(showLocation === s.id ? null : s.id)}>
                              {showLocation === s.id ? "Show possible matches only" : "List activities at this location"}
                            </button>
                            <small>{showLocation === s.id ? "Location only · not AI recommendations" :
                              s.reviewOptions?.length ? "Possible activities · check scope before linking" : "No supported alternatives"}</small>
                            {(showLocation === s.id ? candidates.filter(c =>
                              !!s.location.towerKey && c.location.towerKey === s.location.towerKey &&
                              (s.location.towerWide || (!!s.location.floorKey && (c.location.floorKey === s.location.floorKey || c.location.floorKeys?.includes(s.location.floorKey)) &&
                                (c.location.unitKey || null) === (s.location.unitKey || null))) &&
                              compatible(s.location, c.location)
                            ).map(c => c.id) : s.reviewOptions || []).map(id => {
                              const option = candidateById.get(id);
                              return option && compatible(s.location, option.location) ? (
                                <button key={id} disabled={busy} onClick={() => patch(s.id, {
                                  activityId: id, approved: false, highConfidence: false,
                                  reviewReason: "", reason: "Selected by reviewer. Verify scope and quantity.",
                                  origin: "MANUAL",
                                })}>
                                  <strong>{option.code} · {option.name}</strong>
                                  <small>{option.path} · {locationText(option.location)}</small>
                                </button>
                              ) : null;
                            })}
                          </div>
                        )}
                        {r.activityId && (
                          <button
                            title="Clear selected activity"
                            aria-label="Clear selected activity"
                            disabled={busy}
                            onClick={() =>
                              patch(s.id, {
                                activityId: null,
                                approved: false,
                                highConfidence: false,
                              })
                            }
                          >
                            <X size={14} />
                          </button>
                        )}
                        {a && (
                          <>
                            <small>{a.path}</small>
                            <strong>{locationText(a.location)}</strong>
                            {!compatible(s.location, a.location) ? (
                              <small className="wam-warning">Location not verified. Choose a matching floor or tower activity.</small>
                            ) : !known(s.location, a.location) && !s.location.towerWide && (
                              <small className="wam-warning">
                                Location uncertain; manual reason required.
                              </small>
                            )}
                          </>
                        )}
                      </td>
                      <td>
                        <small>
                          {qty(s.remaining)} {s.uom} available
                        </small>
                        <input
                          aria-label={`Link quantity for ${s.id}`}
                          placeholder="Enter quantity"
                          type="number"
                          min={0.001}
                          max={s.remaining}
                          step={0.001}
                          value={r.quantity || ""}
                          disabled={busy}
                          onChange={(e) =>
                            patch(s.id, {
                              quantity: Number(e.target.value),
                              approved: false,
                            })
                          }
                        />
                      </td>
                      <td>
                        <strong>
                          {!r.activityId ? "No AI match" : r.reason.startsWith("SETU package for review:") ? "SETU suggestion · verify scope" : r.reason.startsWith("Parent suggestion:") ? "Parent activity" : r.highConfidence
                            ? "High confidence - learned"
                            : r.origin === "REFERENCE"
                              ? "Reference recommendation"
                              : "Manual / AI recommendation"}
                        </strong>
                        <p>{reviewEvidence(r.reason)}</p>
                        <button
                          disabled={busy}
                          onClick={() => void queueAction([s.id], "defer")}
                        >
                          Defer item
                        </button>
                        {!r.highConfidence && <small>{s.location.towerWide
                          ? a?.location.towerWide ? "Enter verified tower quantity and drawing or measurement reference"
                            : "Enter verified floor quantity and drawing or measurement reference"
                          : "Verify scope and location. Record your reason for this link."}</small>}
                        <textarea
                          rows={2}
                          aria-label={`Review reason for ${s.id}`}
                          value={r.reviewReason}
                          onChange={(e) =>
                            patch(s.id, {
                              reviewReason: e.target.value,
                              approved: false,
                            })
                          }
                        />
                      </td>
                      <td>
                        <label className="wam-check">
                          <input
                            type="checkbox"
                            aria-label={`Approve measurement ${s.id}`}
                            checked={r.approved}
                            disabled={busy || !valid(r)}
                            onChange={(e) =>
                              patch(s.id, { approved: e.target.checked })
                            }
                          />{" "}
                          Verified
                        </label>
                        {!valid(r) && <small className="wam-warning">
                          {!a ? "Choose an activity" : !compatible(s.location, a.location) ? "Check activity location" :
                            !(r.quantity > 0 && r.quantity <= s.remaining) ? `Enter quantity up to ${qty(s.remaining)} ${s.uom}` :
                            !r.reviewReason.trim() ? "Enter review reference" : "Check existing links"}
                        </small>}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
          {!displayedReviews.length && (
            <p className="wam-notice">No proposals awaiting review.</p>
          )}
        </div>
        {displayedReviews.length > pageSize && (
          <div className="wam-pager">
            <span>
              {reviewCurrent * pageSize + 1}–
              {Math.min((reviewCurrent + 1) * pageSize, displayedReviews.length)} of{" "}
              {displayedReviews.length} proposals
            </span>
            <button
              disabled={reviewCurrent === 0}
              onClick={() => setReviewPage(reviewCurrent - 1)}
            >
              Previous
            </button>
            <button
              disabled={(reviewCurrent + 1) * pageSize >= displayedReviews.length}
              onClick={() => setReviewPage(reviewCurrent + 1)}
            >
              Next
            </button>
          </div>
        )}
      </section>}
      {picker &&
        (() => {
          const row = reviews.find((r) => r.source.id === picker.id);
          if (!row) return null;
          const options = treeSelection;
          return (
            <div
              className="wam-tree-overlay"
              role="dialog"
              aria-modal="true"
              aria-label="Select schedule activity"
            >
              <div className="wam-tree-dialog">
                <div className="wam-section-head">
                  <h3>{row.source.description}</h3>
                  <span>{locationText(row.source.location)}</span>
                  <button aria-label="Close" onClick={() => setPicker(null)}>
                    <X size={18} />
                  </button>
                </div>
                <div className="wam-tree-content">
                  <ScheduleTreePanel
                    projectId={projectId}
                    suppliedWbsNodes={catalog?.wbsNodes}
                    activities={options.map((c) => ({
                      ...c,
                      activityCode: c.code,
                      activityName: c.name,
                    }))}
                    selectedActivityId={picker.activityId}
                    onSelectActivity={(activityId) =>
                      setPicker({ ...picker, activityId })
                    }
                    suggestedActivityIds={[
                      ...row.choices.map((c) => c.id),
                      ...(row.activityId ? [row.activityId] : []),
                    ]}
                  />
                </div>
                <div className="wam-section-head">
                  <button onClick={() => setPicker(null)}>Cancel</button>
                  <button
                    className="wam-primary"
                    disabled={!picker.activityId}
                    onClick={() => {
                      patch(row.source.id, {
                        activityId: picker.activityId,
                        quantity: row.source.location.towerWide ? 0 : row.quantity,
                        reviewReason: "",
                        approved: false,
                        highConfidence:
                          picker.activityId === row.activityId &&
                          row.highConfidence,
                      });
                      setPicker(null);
                    }}
                  >
                    Select activity
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
}
