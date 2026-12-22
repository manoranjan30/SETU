import { useEffect, useMemo, useState } from "react";
import {
  Check,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Copy,
  ListTree,
  Clock,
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
};
type Candidate = {
  id: number;
  code: string;
  name: string;
  path: string;
  location: Location;
  wbsNodeId?: number;
  compatibility?: string;
  score?: number;
};
type Source = {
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
type QueueItem = {
  workOrderItemId: number;
  activityId: number | null;
  status: "PROPOSED" | "DEFERRED";
  reason: string;
  origin: "AI" | "LEARNED" | "MANUAL";
  updatedAt: string;
};
type Catalog = {
  sources: Source[];
  candidates: Candidate[];
  wbsNodes?: {id:number;parentId:number|null;wbsCode:string;wbsName:string}[];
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
};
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
  [l.tower, l.floor].filter(Boolean).join(" / ") || "Unresolved location";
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
    (a.towerKey && b.towerKey && a.towerKey !== b.towerKey) ||
    (a.floorKey && b.floorKey && a.floorKey !== b.floorKey) ||
    (a.tower && b.tower && norm(a.tower) !== norm(b.tower)) ||
    (a.floor && b.floor && norm(a.floor) !== norm(b.floor))
  );
const known = (a: Location, b: Location) =>
  !!a.tower &&
  !!b.tower &&
  ((!a.floor && !b.floor) || (!!a.floor && !!b.floor));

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
    [tower, setTower] = useState(""),
    [floor, setFloor] = useState(""),
    [wo, setWo] = useState(""),
    [page, setPage] = useState(0),
    [onlyOpen, setOnlyOpen] = useState(true),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [usage, setUsage] = useState<{
      model: string;
      tokens: number | null;
      inputChars: number;
    } | null>(null);
  const [events, setEvents] = useState<TraceEvent[]>([]),
    [consoleOpen, setConsoleOpen] = useState(true),
    [requestId, setRequestId] = useState(""),
    [runningRequest, setRunningRequest] = useState("");
  const [queueView, setQueueView] = useState<
    "NEW" | "PROPOSED" | "DEFERRED" | "ALL"
  >("NEW");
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
  const queueCounts = useMemo(
    () =>
      sources
        .filter((s) => s.eligible)
        .reduce(
          (acc, s) => {
            const status = queueById.get(s.id)?.status || "NEW";
            acc[status]++;
            return acc;
          },
          { NEW: 0, PROPOSED: 0, DEFERRED: 0 },
        ),
    [sources, queueById],
  );
  const filtered = useMemo(
    () =>
      sources
        .filter(
          (s) =>
            (!onlyOpen || s.eligible) &&
            (queueView === "ALL" ||
              (queueById.get(s.id)?.status || "NEW") === queueView) &&
            (!tower || s.location.tower === tower) &&
            (!floor || s.location.floor === floor) &&
            (!wo || s.workOrder === wo) &&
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
    [sources, onlyOpen, tower, floor, wo, search, queueView, queueById],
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
      Math.max(0, Math.ceil(filtered.length / 50) - 1),
    ),
    visible = filtered.slice(current * 50, (current + 1) * 50);
  const toggle = (id: number) =>
    setSelected((old) =>
      old.includes(id)
        ? old.filter((x) => x !== id)
        : old.length < limit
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
  const openReview = (ids: number[]) => {
    if (reviews.some(r=>r.approved) && !confirm('Replace current review selections?')) return;
    const rows = ids.flatMap((id) => {
      const source = sources.find((s) => s.id === id);
      const q = queueById.get(id);
      if (!source?.eligible) return [];
      return [
        {
          source,
          choices: [],
          activityId:
            q?.activityId &&
            candidates.some(
              (c) =>
                c.id === q.activityId &&
                compatible(source.location, c.location) &&
                !source.existing.some((e) => e.activityId === c.id),
            )
              ? q.activityId
              : null,
          reason: q?.reason || "Manual review",
          origin: q?.origin,
          quantity: source.remaining,
          approved: false,
          reviewReason: "",
        },
      ];
    });
    setReviews(rows);
    setSelected([]);
    setUsage(null);
  };
  const queueAction = async (ids: number[], action: "defer" | "retry") => {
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
      setMessage(
        action === "defer"
          ? `${ids.length} moved to deferred queue.`
          : `${ids.length} returned to new queue.`,
      );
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
        silent,
      );
      setCatalog((old) =>
        old ? { ...old, queue: data.queue || old.queue } : old,
      );
      setReviews(
        data.rows.map(
          (r: Omit<Review, "quantity" | "approved" | "reviewReason">) => ({
            ...r,
            quantity: r.source.remaining,
            approved: false,
            reviewReason: "",
          }),
        ),
      );
      setSelected([]);
      setUsage({
        model: data.model,
        tokens: data.tokens,
        inputChars: data.inputChars,
      });
      if (Array.isArray(data.trace)) setEvents(data.trace);
      else append("REVIEW", `${data.rows.length} rows returned.`);
      const deferredIds = new Set((data.queue as QueueItem[] || []).filter(q=>q.status==='DEFERRED').map(q=>q.workOrderItemId));
      const skipped = data.rows.filter((r: Review) => deferredIds.has(r.source.id)).length;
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
  const valid = (r: Review) => {
    const a = candidates.find((c) => c.id === r.activityId);
    return (
      r.source.eligible &&
      !!a &&
      compatible(r.source.location, a.location) &&
      !r.source.existing.some((e) => e.activityId === a.id) &&
      r.quantity > 0 &&
      r.quantity <= r.source.remaining &&
      (known(r.source.location, a.location) || !!r.reviewReason.trim())
    );
  };
  const approved = reviews.filter((r) => r.approved && valid(r));
  const confirmMappings = async () => {
    if (
      !approved.length ||
      !confirm(
        `Confirm ${approved.length} reviewed measurement links? Existing allocations will be rechecked.`,
      )
    )
      return;
    setBusy(true);
    append(
      "CONFIRM",
      `Checking ${approved.length} reviewed links against current allocations.`,
    );
    try {
      const { data } = await api.post(
        `${path}/confirm`,
        {
          rows: approved.map((r) => ({
            workOrderItemId: r.source.id,
            activityId: r.activityId,
            quantity: r.quantity,
            expectedRemaining: r.source.remaining,
            reason: r.reviewReason || r.reason,
          })),
        },
        silent,
      );
      setMessage(`${data.created} links saved.`);
      append("SAVED", `${data.created} links committed.`);
      onMapped();
      const refreshed = await api.get<Catalog>(`${path}/catalog`, silent);
      setCatalog(refreshed.data);
      setReviews((old) =>
        old.filter((r) => !approved.some((a) => a.source.id === r.source.id)),
      );
      setSelected([]);
    } catch (e) {
      setMessage(err(e));
      append("ERROR", err(e));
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
      <section className="wam-panel wam-console">
        <div className="wam-section-head">
          <h3>
            <Terminal size={15} /> AI console
          </h3>
          <span>{runningRequest ? "Running" : busy ? "Working" : "Idle"}</span>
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
          <button disabled={!!runningRequest} onClick={() => setEvents([])}>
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
        {(["NEW", "PROPOSED", "DEFERRED", "ALL"] as const).map((status) => (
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
              : status === "PROPOSED"
                ? "Awaiting review"
                : status === "DEFERRED"
                  ? "Deferred / manual"
                  : "All"}{" "}
            {status !== "ALL" && <strong>{queueCounts[status]}</strong>}
          </button>
        ))}
      </nav>
      <div className="wam-filters">
        <label>
          <span>Work order</span>
          <select
            value={wo}
            onChange={(e) => {
              setWo(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All work orders</option>
            {[...new Set(sources.map((s) => s.workOrder))].map((w) => (
              <option key={w}>{w}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Tower / block</span>
          <select
            value={tower}
            onChange={(e) => {
              setTower(e.target.value);
              setFloor("");
              setPage(0);
            }}
          >
            <option value="">All towers</option>
            {[
              ...new Set(sources.map((s) => s.location.tower).filter(Boolean)),
            ].map((t) => (
              <option key={t!}>{t}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Floor</span>
          <select
            value={floor}
            onChange={(e) => {
              setFloor(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All floors</option>
            {[
              ...new Set(
                sources
                  .filter((s) => !tower || s.location.tower === tower)
                  .map((s) => s.location.floor)
                  .filter(Boolean),
              ),
            ]
              .sort((a, b) =>
                a!.localeCompare(b!, undefined, { numeric: true }),
              )
              .map((f) => (
                <option key={f!}>{f}</option>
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
              setPage(0);
            }}
          />{" "}
          Available only
        </label>
      </div>
      <section className="wam-panel">
        <div className="wam-section-head">
          <h3>Select measurement quantities</h3>
          <span>
            {selected.length}/{limit} selected
          </span>
          <button
            disabled={busy}
            onClick={async () => {
              try {
                const latest=await refreshLimits();
                const liveQueue=new Map((latest.queue||[]).map(q=>[q.workOrderItemId,q]));
                setPage(0);
                setSelected(filtered.filter(s=>s.eligible&&(queueView==='ALL'?!liveQueue.has(s.id):(liveQueue.get(s.id)?.status||'NEW')===queueView)).slice(0,latest.limits.maxRows).map(s=>s.id));
              } catch(e) { setMessage(err(e)); }
            }}
          >
            Select batch
          </button>
          <button onClick={() => setSelected([])} disabled={busy}>
            Clear
          </button>
          <button
            className="wam-primary"
            disabled={
              busy ||
              !selected.length ||
              !catalog?.limits.enabled ||
              catalog.job?.ready === false ||
              (queueView !== 'DEFERRED' && selected.every((id) => queueById.has(id)))
            }
            onClick={() => void suggest()}
          >
            <Sparkles size={15} />
            {busy ? "Working..." : queueView === 'DEFERRED' ? 'Check learned matches' : "Suggest links"}
          </button>
          <button
            disabled={busy || !selected.length}
            onClick={() => openReview(selected)}
          >
            <ListTree size={15} /> Manual review
          </button>
          <button
            disabled={busy || !selected.length}
            onClick={() => void queueAction(selected, "defer")}
          >
            <Clock size={15} /> Defer
          </button>
          {queueView === "DEFERRED" && (
            <button
              disabled={busy || !selected.length}
              onClick={() => void queueAction(selected, "retry")}
            >
              Return to AI queue
            </button>
          )}
        </div>
        <div className="wam-scroll wam-source-scroll">
          <table>
            <thead>
              <tr>
                <th></th>
                <th>WO / Vendor</th>
                <th>Quantity scope</th>
                <th>Location</th>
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
                        !s.eligible ||
                        (!selected.includes(s.id) && selected.length >= limit)
                      }
                      onChange={() => toggle(s.id)}
                    />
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
                        : {queueById.get(s.id)?.reason}
                      </small>
                    )}
                  </td>
                  <td>{locationText(s.location)}</td>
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
            disabled={(current + 1) * 50 >= filtered.length}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      </section>
      <section className="wam-panel wam-review">
        <div className="wam-section-head">
          <h3>Review proposed linkages</h3>
          {usage && (
            <span>
              {usage.model} · {usage.tokens ?? "Unknown"} tokens ·{" "}
              {usage.inputChars} input characters
            </span>
          )}
          <span>
            {approved.length}/{reviews.length} approved
          </span>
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
            <Check size={16} /> Confirm links
          </button>
        </div>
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
              {reviews.map((r) => {
                const s = r.source,
                  a = candidates.find((c) => c.id === r.activityId);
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
                            setTreeSelection(candidates.filter(c=>compatible(s.location,c.location)&&!s.existing.some(e=>e.activityId===c.id)));
                            setPicker({ id: s.id, activityId: r.activityId });
                          }}
                        className="wam-tree-button"
                      >
                        <ListTree size={15} />
                        {a
                          ? `${a.code} - ${a.name}`
                          : "Choose from schedule tree"}
                      </button>
                      {r.activityId && (
                        <button
                          title="Clear selected activity"
                          aria-label="Clear selected activity"
                          disabled={busy}
                          onClick={() =>
                            patch(s.id, { activityId: null, approved: false })
                          }
                        >
                          <X size={14} />
                        </button>
                      )}
                      {a && (
                        <>
                          <small>{a.path}</small>
                          <strong>{locationText(a.location)}</strong>
                          {!known(s.location, a.location) && (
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
                        type="number"
                        min={0.001}
                        max={s.remaining}
                        step={0.001}
                        value={r.quantity}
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
                      {r.origin === "LEARNED" && (
                        <strong>Learned mapping</strong>
                      )}
                      <p>{r.reason}</p>
                      <button
                        disabled={busy}
                        onClick={() => void queueAction([s.id], "defer")}
                      >
                        Defer item
                      </button>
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
                        Confirmed
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!reviews.length && (
            <p className="wam-notice">No proposals awaiting review.</p>
          )}
        </div>
      </section>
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
                    suggestedActivityIds={[...row.choices.map((c) => c.id), ...(row.activityId ? [row.activityId] : [])]}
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
                        approved: false,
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
