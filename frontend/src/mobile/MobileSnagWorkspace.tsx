import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, FileDown, Plus, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import api from "../api/axios";
import { getPublicFileUrl } from "../api/baseUrl";
import { PermissionCode } from "../config/permissions";
import { useAuth } from "../context/AuthContext";
import { displayDateTime } from "../utils/display-date";
import {
  snagService,
  type SnagItemDetail,
  type SnagAnalytics,
  type SnagListDetail,
  type SnagPhoto,
  type SnagProcessStepConfig,
  type SnagUnitSummary,
  type SnagVendor,
} from "../services/snag.service";
import { downloadBlob } from "../utils/file-download.utils";
import { cachedSnag, enqueueSnag, pendingSnags, resolveSnag, type PendingSnag } from "./snagQueue";

type PointAction = "raise" | "rectify" | "confirm" | "reject" | "hold";
type Editor = { action: PointAction; item?: SnagItemDetail };
type ApprovalStep = {
  stepOrder?: number;
  assignedUserId?: number | null;
  assignedUserIds?: number[] | null;
  assignedRoleId?: number | null;
};

const actionNames: Record<PointAction, string> = {
  raise: "Add snag point",
  rectify: "Mark rectified",
  confirm: "Confirm de-snag",
  reject: "Not satisfactory",
  hold: "Put on hold",
};

const itemLabels = {
  open: "Open",
  rectified: "Awaiting verification",
  closed: "De-snag confirmed",
  on_hold: "On hold",
};
const SnagPhotoEditor = lazy(() => import("../components/quality/ImageAnnotationEditor"));


function SnagAnalyticsPanel({ report }: { report: SnagAnalytics }) {
  const [dimension, setDimension] = useState("byProcessStep");
  const groups = {
    byProcessStep: "Stage", byStatus: "Status", byTower: "Tower", byFloor: "Floor",
    byRoom: "Room", byActivity: "Activity", byPriority: "Priority", agingBuckets: "Ageing", recurringSnags: "Recurring issues",
  } as const;
  const rows = (report[dimension as keyof typeof groups] || []).filter((row) => row.count > 0);
  const max = Math.max(1, ...rows.map((row) => row.count));
  const summary = report.summary;
  return <div className="mobile-stack">
    <div className="mobile-card mobile-card-pad mobile-quality-fields">
      {Object.entries({
        Units: summary.totalUnits, "Customer ready": summary.customerInspectionReadyUnits,
        "Open points": summary.openSnagPoints, "Awaiting verification": summary.rectifiedPendingDesnag,
        "Not satisfactory": summary.notSatisfactoryPoints, "Average open age": `${summary.averageOpenAgeDays} days`,
      }).map(([label, value]) => <div key={label}><small>{label}</small><h3 className="mobile-title">{value}</h3></div>)}
    </div>
    <section className="mobile-card mobile-card-pad mobile-stack">
      <label className="mobile-stack">Breakdown<select className="mobile-select" value={dimension} onChange={(event) => setDimension(event.target.value)}>
        {Object.entries(groups).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {!rows.length && <p>No results for this breakdown.</p>}
      {rows.map((row) => <div key={row.label} className="mobile-quality-chart-row">
        <div className="mobile-row"><span>{row.label}</span><strong>{row.count}</strong></div>
        <meter min={0} max={max} value={row.count} aria-label={row.label} />
      </div>)}
    </section>
    {!!report.blockedUnits?.length && <section className="mobile-card mobile-card-pad mobile-stack">
      <h3 className="mobile-title">Blocked units</h3>
      {report.blockedUnits.map((row) => <div className="mobile-row" key={row.listId}><strong>{row.unitLabel}</strong><span>Stage {row.currentRound} · {row.status.replace(/_/g, " ")}</span></div>)}
    </section>}
  </div>;
}

function messageFor(error: unknown) {
  const message = (error as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  if (typeof message === "string") return message;
  if (Array.isArray(message)) return message.join(". ");
  return "Unable to complete the request. Check your connection and try again.";
}

type PointAudit = {
  raisedByName?: string;
  rectifiedByName?: string;
  closedByName?: string;
  rectificationHistory?: Array<{
    rectifiedByName?: string; rectifiedAt?: string; rectificationNotes?: string;
    rejectedByName?: string; rejectedAt?: string; remarks?: string;
  }>;
};

function PointHistory({ item }: { item: SnagItemDetail & PointAudit }) {
  const stamp = (name?: string, time?: string | null) =>
    [name, time && displayDateTime(time)].filter(Boolean).join(" · ");
  return <div className="mobile-point-history">
    {item.raisedAt && <small>Raised: {stamp(item.raisedByName, item.raisedAt)}</small>}
    {item.rectifiedAt && <small>Rectified: {stamp(item.rectifiedByName, item.rectifiedAt)}</small>}
    {item.closedAt && <small>Closed: {stamp(item.closedByName, item.closedAt)}</small>}
    {!!item.rectificationHistory?.length && <details>
      <summary>Previous attempts ({item.rectificationHistory.length})</summary>
      {item.rectificationHistory.map((entry, index) => <div key={index}>
        <small>Rectified: {stamp(entry.rectifiedByName, entry.rectifiedAt)}</small>
        {entry.rectificationNotes && <p>{entry.rectificationNotes}</p>}
        <small>Rejected: {stamp(entry.rejectedByName, entry.rejectedAt)}</small>
        {entry.remarks && <p>{entry.remarks}</p>}
      </div>)}
    </details>}
  </div>;
}

function stateFor(unit: SnagUnitSummary, stage: number) {
  if (!unit.snagListId) return stage === 1 ? "Not ready" : "Locked";
  if (stage < unit.currentRound || (stage === unit.currentRound && ["released", "handover_ready"].includes(unit.overallStatus))) return "Completed";
  if (stage > unit.currentRound) return stage === unit.currentRound + 1 && unit.overallStatus === "released" ? "Ready to request" : "Locked";
  const labels: Partial<Record<SnagUnitSummary["overallStatus"], string>> = {
    unready: "Not ready", ready_for_snag: "Ready for snagging", snagging: "Snagging", desnagging: "De-snagging",
  };
  return labels[unit.overallStatus] || "Not ready";
}

function snagOperationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
function PhotoStrip({ photos, label }: { photos?: SnagPhoto[]; label: string }) {
  if (!photos?.length) return null;
  return <div><small>{label}</small><div className="mobile-photo-strip">
    {photos.map((photo) => (
      <a key={photo.id} href={getPublicFileUrl(photo.fileUrl)} target="_blank" rel="noreferrer">
        <img loading="lazy" src={getPublicFileUrl(photo.fileUrl)} alt={label} />
      </a>
    ))}
  </div></div>;
}

export default function MobileSnagWorkspace({ projectId }: { projectId: number }) {
  const { user, hasPermission } = useAuth();
  const canRead = hasPermission(PermissionCode.QUALITY_SNAG_READ);
  const canCreate = hasPermission(PermissionCode.QUALITY_SNAG_CREATE);
  const canUpdate = hasPermission(PermissionCode.QUALITY_SNAG_UPDATE);
  const canApprove = hasPermission(PermissionCode.QUALITY_SNAG_APPROVE);
  const [units, setUnits] = useState<SnagUnitSummary[]>([]);
  const [steps, setSteps] = useState<SnagProcessStepConfig[]>([]);
  const [vendors, setVendors] = useState<SnagVendor[]>([]);
  const [stage, setStage] = useState(1);
  const [query, setQuery] = useState("");
  const [block, setBlock] = useState<number | null>(null);
  const [tower, setTower] = useState<number | null>(null);
  const [customerReady, setCustomerReady] = useState(false);
  const [unit, setUnit] = useState<SnagUnitSummary | null>(null);
  const [pending, setPending] = useState<PendingSnag[]>([]);
  const owner = Number(user?.id);
  const cacheKey = `${owner}:${projectId}:`;
  const loadUnits = () => cachedSnag(cacheKey + "units", () => snagService.listUnits(projectId));
  const [detail, setDetail] = useState<SnagListDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pointFilter, setPointFilter] = useState("all");
  const [expandedPoint, setExpandedPoint] = useState<number | null>(null);
  useEffect(() => { setPointFilter("all"); setExpandedPoint(null); }, [unit, stage]);
  const [closure, setClosure] = useState(false);
  const [signature, setSignature] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState<SnagAnalytics | null>(null);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [bulk, setBulk] = useState<"rectify" | "confirm" | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [resetting, setResetting] = useState(false);
  const [visitedPoints, setVisitedPoints] = useState<Record<number, SnagItemDetail[]>>({});
  const admin = user?.roles.includes("Admin") || user?.username?.toLowerCase() === "admin";
  const operationLock = useRef(false);

  const activeSteps = useMemo(() => steps.filter((step) => step.isActive)
    .sort((a, b) => a.workflowSerialNo - b.workflowSerialNo), [steps]);
  const fallbackStages = useMemo(() => Array.from(new Set([
    1, ...units.flatMap((row) => [row.currentRound, ...(row.overallStatus === "released" ? [row.currentRound + 1] : [])]),
  ])).filter((order) => order > 0).sort((a, b) => a - b), [units]);
  const stageOptions = activeSteps.length ? activeSteps.map((step) => ({
    order: step.workflowSerialNo, name: step.name,
  })) : fallbackStages.map((order) => ({ order, name: `Snag Stage ${order}` }));
  const scope = units.filter(row => !customerReady || row.overallStatus === "handover_ready");
  const hasBlocks = scope.some(row => row.blockId != null);
  const blocks = new Map(scope.map(row => [row.blockId ?? -1, row.blockLabel || "Other towers"]));
  const scoped = scope.filter(row => block === null || (row.blockId ?? -1) === block);
  const towers = new Map(scoped.map(row => [row.towerId, row.towerLabel]));
  const visible = scoped.filter(row => (tower === null || row.towerId === tower) &&
    [row.unitLabel, row.blockLabel, row.towerLabel, row.floorLabel].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const elevation = (label: string) => /terrace|roof/i.test(label) ? 10000 :
    /basement|^b\d/i.test(label) ? -Number(label.match(/\d+/)?.[0] || 1) : Number(label.match(/\d+/)?.[0] || 0);
  const floors = new Map<number, SnagUnitSummary[]>();
  for (const row of visible) {
    if (!floors.has(row.floorId)) floors.set(row.floorId, []);
    floors.get(row.floorId)!.push(row);
  }
  const resetTree = () => { setBlock(null); setTower(null); setQuery(""); };
  const current = detail?.rounds.find((round) => round.roundNumber === stage);
  const level = current?.currentVerifierLevel || current?.activeVerifierLevel?.levelOrder || 1;
  const assignedStep = current?.approvals?.find((approval) => approval.status === "pending")?.steps
    .find((step) => (step as ApprovalStep).stepOrder === level) as ApprovalStep | undefined;
  const userIds = [assignedStep?.assignedUserId, ...(assignedStep?.assignedUserIds || [])].filter(Boolean);
  // Project-role membership is evaluated by the server, not by global role names.
  const checker = canApprove && (user?.roles.includes("Admin") || !userIds.length ||
    Boolean(assignedStep?.assignedRoleId) || userIds.includes(user?.id));
  const thisStageActive = Boolean(current && detail?.currentRound === stage && !current.isSkipped &&
    !current.finalClosureSignedAt && detail?.overallStatus !== "handover_ready" && detail?.overallStatus !== "released");
  const points = current?.items ?? [];
  const activePoints = points.filter((item) => (item.verifierLevelOrder || 1) === level);
  const closeWithoutPoints = !activePoints.length && current?.snagPhaseStatus === "open";
  const waiting = pending.filter(job => job.list === detail?.id);
  const canClose = !waiting.length && thisStageActive && checker && (closeWithoutPoints
    ? Boolean((current as typeof current & { canCloseWithoutPoints?: boolean })?.canCloseWithoutPoints ?? current?.activeVerifierLevel?.isActive)
    : Boolean(current?.canCloseLevel && activePoints.every((item) => item.status === "closed")));
  const config = (detail?.processSteps || activeSteps).find((step) => step.workflowSerialNo === stage);
  const requiredPhoto = editor?.action === "raise" ? config?.raisePhotoRequired :
    editor?.action === "rectify" ? config?.rectificationPhotoRequired :
    editor?.action === "confirm" ? config?.desnagCompletionPhotoRequired : false;

  useEffect(() => {
    if (!projectId || !canRead) return;
    let live = true;
    loadUnits().then((rows) => { if (live) setUnits(rows); })
      .catch((err) => { if (live) setError(messageFor(err)); })
      .finally(() => { if (live) setLoading(false); });
    cachedSnag(cacheKey + "steps", () => snagService.listProcessSteps(projectId)).then((rows) => { if (live) setSteps(rows); }).catch(() => undefined);
    if (canApprove) {
      cachedSnag(cacheKey + "vendors", () => snagService.listVendors(projectId)).then((rows) => { if (live) setVendors(rows); }).catch(() => undefined);
      api.get("/users/me/signature").then(({ data }) => { if (live) setSignature(data?.signatureData || null); }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [projectId, canRead, canApprove, hasPermission, owner]);

  useEffect(() => {
    if (!owner || !canRead) return;
    let live = true;
    const update = () => void pendingSnags(owner).then(jobs => {
      if (live) setPending(jobs.filter(job => job.project === projectId));
    }).catch(() => { if (live) setError("Offline storage unavailable."); });
    const synced = (event: Event) => {
      const next = (event as CustomEvent<SnagListDetail>).detail;
      if (next.id === detail?.id) acceptDetail(next);
      else void loadUnits().then(setUnits).catch(() => undefined);
    };
    update();
    window.addEventListener("snag-queue", update);
    window.addEventListener("snag-synced", synced);
    return () => {
      live = false;
      window.removeEventListener("snag-queue", update);
      window.removeEventListener("snag-synced", synced);
    };
  }, [owner, projectId, detail?.id, canRead]);

  const queueNotice = pending.length > 0 && <section className="mobile-card mobile-card-pad" role="status">
    <strong>{pending.length} waiting to sync</strong>
    {pending.map(job => <div key={job.id}>
      <p>{job.action} · {String(job.body.defectTitle || job.item || "Level " + job.level)} · {job.photos.length} photos</p>
      {job.problem && <><strong>{job.problem}</strong>
        <div className="mobile-action-row">
          <button className="mobile-button secondary" onClick={() => {
            if (window.confirm("Have you checked that the server did not apply this action?")) void run(() => resolveSnag(job, true));
          }}>Retry</button>
          <button className="mobile-button secondary" onClick={() => {
            if (window.confirm("Remove this local submission and its photos? This cannot be undone.")) void run(() => resolveSnag(job, false));
          }}>Remove</button>
        </div>
      </>}
    </div>)}
  </section>;
  async function queue(job: Omit<PendingSnag, "owner" | "project" | "list" | "stage" | "level">) {
    if (!detail || !owner) throw new Error("Sign in before saving.");
    await enqueueSnag({ ...job, owner, project: projectId, list: detail.id, stage, level });
  }
  function leaveUnit() {
    setUnit(null); setDetail(null); setError(""); setEditor(null); setClosure(false);
    setBulk(null); setSelected([]); setResetting(false);
    void run(async () => setUnits(await loadUnits()));
  }
  useEffect(() => {
    const back = (event: Event) => {
      if (busy) { event.preventDefault(); return; }
      if (editor) {
        if (!window.dispatchEvent(new Event("snag-editor-back", { cancelable: true }))) {
          event.preventDefault(); return;
        }
        setEditor(null);
      } else if (closure) setClosure(false);
      else if (bulk) { setBulk(null); setSelected([]); }
      else if (resetting) setResetting(false);
      else if (unit) leaveUnit();
      else if (showAnalytics) setShowAnalytics(false);
      else if (query) setQuery("");
      else if (tower !== null) setTower(null);
      else if (block !== null) setBlock(null);
      else return;
      event.preventDefault();
    };
    window.addEventListener("mobile-back", back);
    return () => window.removeEventListener("mobile-back", back);
  });

  function acceptDetail(next: SnagListDetail) {
    setDetail(next);
    setVisitedPoints((previous) => ({ ...previous, [next.qualityUnitId]: next.rounds.flatMap((round) => round.items || []) }));
    if (next.processSteps?.length) setSteps(next.processSteps);
    setUnits((rows) => rows.map((row) => row.qualityUnitId === next.qualityUnitId
      ? { ...row, snagListId: next.id, currentRound: next.currentRound, overallStatus: next.overallStatus }
      : row));
  }

  async function run(task: () => Promise<void>) {
    if (operationLock.current) return;
    operationLock.current = true;
    setBusy(true);
    setError("");
    try { await task(); }
    catch (err) { setError(messageFor(err)); }
    finally { operationLock.current = false; setBusy(false); }
  }

  function openUnit(row: SnagUnitSummary) {
    void run(async () => {
      const next = row.snagListId ? await cachedSnag(cacheKey + "list:" + row.snagListId, () => snagService.getList(projectId, row.snagListId!)) : null;
      setUnit(row);
      setDetail(null);
      if (next) acceptDetail(next);
    });
  }

  if (!canRead) return <p className="mobile-card mobile-card-pad">You don’t have access to this snag register.</p>;
  if (!projectId) return <p className="mobile-card mobile-card-pad">Select a project first.</p>;

  if (!unit) return (
    <div className="mobile-stack mobile-snag">
      {queueNotice}
      <div className="mobile-row">
        <h2 className="mobile-title">Unit register</h2>
        <button className="mobile-icon-button" type="button" aria-label="Refresh units" disabled={busy} onClick={() => void run(async () => setUnits(await snagService.listUnits(projectId)))}><RefreshCw size={18} /></button>
      </div>
      <button className="mobile-button secondary" disabled={busy} onClick={() => {
        if (showAnalytics) { setShowAnalytics(false); return; }
        void run(async () => { setAnalytics(await snagService.getAnalytics(projectId)); setShowAnalytics(true); });
      }}>{showAnalytics ? "Back to unit register" : "Snag analytics"}</button>
      {showAnalytics && analytics ? <SnagAnalyticsPanel report={analytics} /> : <>
      <div className="mobile-pill-tabs" aria-label="Snag stages">
        {stageOptions.map((option) => <button key={option.order} className={stage === option.order && !customerReady ? "active" : ""} aria-pressed={stage === option.order && !customerReady} disabled={busy} onClick={() => { setStage(option.order); setCustomerReady(false); }}>{option.name}</button>)}
        <button className={customerReady ? "active" : ""} aria-pressed={customerReady} disabled={busy} onClick={() => { resetTree(); setCustomerReady(true); }}>Customer inspection ready</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {loading ? <p role="status">Loading units...</p> : <>
        <nav className="snag-crumbs" aria-label="Unit location">
          <button disabled={busy} onClick={resetTree}>{hasBlocks ? "Blocks" : "Towers"}</button>
          {block !== null && <button disabled={busy} onClick={() => { setTower(null); setQuery(""); }}>› {blocks.get(block)}</button>}
          {tower !== null && <strong>› {towers.get(tower)}</strong>}
        </nav>
        <input className="mobile-input" aria-label="Find unit" placeholder="Find unit" value={query} onChange={event => setQuery(event.target.value)} />
        {!visible.length ? <p className="mobile-empty">No matching units</p> :
          tower === null && !query.trim() ? <div className="mobile-snag-units">
            {[...(hasBlocks && block === null ? blocks : towers)].sort((a,b) => natural(a[1],b[1])).map(([id,label]) =>
              <button key={id} className="mobile-project-row" disabled={busy} onClick={() => {
                if (hasBlocks && block === null) setBlock(id); else setTower(id);
              }}><strong>{label}</strong><small>{visible.filter(row => (hasBlocks && block === null ? row.blockId ?? -1 : row.towerId) === id).length} units</small><ChevronRight size={16}/></button>)}
          </div> : [...floors.values()].sort((a,b) => elevation(b[0].floorLabel)-elevation(a[0].floorLabel) || natural(b[0].floorLabel,a[0].floorLabel)).map(group =>
            <section key={group[0].floorId} className="snag-floor">
              <h3>{tower === null && group[0].towerLabel + " / "}{group[0].floorLabel} <small>{group.length} units</small></h3>
              <div>{group.sort((a,b) => natural(a.unitLabel,b.unitLabel)).map(row => {
                const status = customerReady ? "Customer ready" : stateFor(row, stage);
                return <button key={row.qualityUnitId} data-status={status} disabled={busy || status === "Locked"} onClick={() => {
                  if (customerReady) setStage(row.currentRound);
                  openUnit(row);
                }}><strong>{row.unitLabel}</strong><small>{status}</small></button>;
              })}</div>
            </section>)}
      </>}
      </>}
      {showAnalytics && error && <p className="mobile-chip danger" role="alert">{error}</p>}
    </div>
  );

  const readiness = canCreate && ((!detail && stage === 1) ||
    (detail?.overallStatus === "released" && stage === detail.currentRound + 1));
  const name = stageOptions.find((option) => option.order === stage)?.name || `Snag Stage ${stage}`;
  const nextStage = detail?.overallStatus === "released"
    ? stageOptions.find((option) => option.order === detail.currentRound + 1) : undefined;
  const canRaise = !waiting.some(job => job.action === "level closure") && thisStageActive && checker && (current?.canRaiseSnag ||
    (!!current && current.snagPhaseStatus !== "open" && current.desnagPhaseStatus !== "locked"));
  return (
    <div className="mobile-stack mobile-snag">
      <div className="mobile-row">
        <button className="mobile-button secondary" disabled={busy} onClick={leaveUnit}><ArrowLeft size={16} /> Units</button>
        {current && detail && <button className="mobile-button secondary" disabled={busy} onClick={() => void run(async () => downloadBlob(await snagService.downloadStatusReport(projectId, detail.id, stage), `snag-${detail.id}-stage-${stage}.pdf`))}><FileDown size={16} /> PDF report</button>}
      </div>
      <div className="mobile-card mobile-card-pad">
        <h2 className="mobile-title">{unit.unitLabel}</h2>
        <p className="mobile-subtitle">{name} · {stateFor(detail ? { ...unit, snagListId: detail.id, overallStatus: detail.overallStatus, currentRound: detail.currentRound } : unit, stage)}</p>
      </div>
      {error && <p className="mobile-chip danger" role="alert">{error}</p>}
      {readiness && <button className="mobile-button" disabled={busy} onClick={() => void run(async () => acceptDetail(detail
        ? await snagService.markCurrentRoundReady(projectId, detail.id)
        : await snagService.createOrGetList(projectId, { qualityUnitId: unit.qualityUnitId })))}>
        Mark ready for {name}
      </button>}
      {canCreate && nextStage && nextStage.order !== stage && <button type="button" className="mobile-button secondary" disabled={busy} onClick={() => setStage(nextStage.order)}>Open {nextStage.name}</button>}
      {!current && !readiness && <p className="mobile-card mobile-card-pad">This stage has not started.</p>}
      {queueNotice}
      {current && detail && <>
        {!!current.verifierLevels?.length && <section className="mobile-card mobile-card-pad">
          <h3 className="mobile-section-title">Verifier levels</h3>
          <ol className="mobile-snag-levels">
            {current.verifierLevels.map((row) => <li key={row.levelOrder}>
              <strong>L{row.levelOrder} · {row.levelName}</strong>
              <span className={`mobile-chip${row.closure ? "" : row.isActive ? " warn" : ""}`}>{row.closure ? "Closed" : thisStageActive && row.isActive ? "Active" : row.status.replace(/_/g, " ")}</span>
              {row.closure && <small>{row.closure.closedBy?.displayName || row.closure.closedBy?.username || "Checker"}{row.closure.closedAt && ` · ${new Date(row.closure.closedAt).toLocaleString()}`}</small>}
            </li>)}
          </ol>
        </section>}
        {!editor && !closure && !bulk && !resetting && <div className="mobile-action-row">
          {canRaise && <button className="mobile-button" disabled={busy} onClick={() => setEditor({ action: "raise" })}><Plus size={17} /> Raise Snag</button>}
          {canClose && <button className="mobile-button secondary" disabled={busy} onClick={() => setClosure(true)}>{stageClosureLabel(current.canFinalCloseStage, current.verifierLevels?.at(-1)?.levelOrder, level)}</button>}
          {thisStageActive && canUpdate && current.canRectify && activePoints.some((point) => point.status === "open") && <button className="mobile-button secondary" disabled={busy} onClick={() => { setBulk("rectify"); setSelected([]); }}>Bulk rectify</button>}
          {thisStageActive && checker && current.canConfirmDesnag && activePoints.some((point) => point.status === "rectified") && <button className="mobile-button secondary" disabled={busy} onClick={() => { setBulk("confirm"); setSelected([]); }}>Bulk confirm</button>}
          {admin && hasPermission(PermissionCode.QUALITY_SNAG_DELETE) && detail.currentRound === stage && <button className="mobile-button danger" disabled={busy} onClick={() => setResetting(true)}>Reset stage to unready</button>}
        </div>}
        {resetting && <form className="mobile-card mobile-card-pad mobile-stack" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const reason = String(form.get("reason") || "").trim();
          if (!reason || !form.has("confirmReset")) return;
          void run(async () => {
            const next = await snagService.adminResetRoundToUnready(projectId, current.id, { reason });
            if ("deletedList" in next) {
              setDetail(null);
              setVisitedPoints((previous) => {
                const remaining = { ...previous }; delete remaining[unit.qualityUnitId]; return remaining;
              });
              setUnits((rows) => rows.map((row) => row.qualityUnitId === unit.qualityUnitId
                ? { ...row, snagListId: null, currentRound: 1, overallStatus: "unready" } : row));
            } else acceptDetail(next);
            setResetting(false);
            setUnits(await snagService.listUnits(projectId));
          });
        }}>
          <strong>Delete points and reset {name}?</strong>
          <p>This deletes points, evidence and approvals for the current stage. Resetting Stage 1 removes the entire unit snag record. This cannot be undone.</p>
          <label className="mobile-stack">Reset reason<textarea className="mobile-textarea" name="reason" required /></label>
          <label className="mobile-snag-check"><input type="checkbox" name="confirmReset" required /> I confirm this reset.</label>
          <div className="mobile-action-row"><button className="mobile-button danger" disabled={busy}>Delete and reset</button><button type="button" className="mobile-button secondary" disabled={busy} onClick={() => setResetting(false)}>Cancel</button></div>
        </form>}
        {bulk && <form className="mobile-card mobile-card-pad mobile-stack" onSubmit={(event) => {
          event.preventDefault();
          if (!selected.length) return;
          const form = new FormData(event.currentTarget);
          const notes = String(form.get("notes") || "").trim();
          const files = form.getAll("photo").filter((file): file is File => file instanceof File && !!file.size);
          if ((bulk === "rectify" ? config?.rectificationPhotoRequired : config?.desnagCompletionPhotoRequired) && !files.length) return;
          void run(async () => {
            const created = new Date().toISOString();
            if (bulk === "confirm") {
              await queue({ id: snagOperationId(), created, action: "bulk confirm", photos: files, urls: [],
                path: `/snag/${projectId}/lists/${detail.id}/rounds/${stage}/items/bulk-close`,
                body: { itemIds: selected, remarks: notes }, photoKey: "closurePhotoUrls" });
            } else {
              for (const id of selected) {
                await queue({ id: snagOperationId(), created, action: "rectify", item: id, photos: files, urls: [],
                  path: `/snag/${projectId}/items/${id}/rectify`, body: { rectificationNotes: notes, clientActionAt: created }, photoKey: "afterPhotoUrls" });
                setSelected(previous => previous.filter(value => value !== id));
              }
            }
            setBulk(null); setSelected([]);
          });
        }}>
          <strong>{bulk === "rectify" ? "Bulk rectification" : "Bulk de-snag confirmation"} · {selected.length} selected</strong>
          <label className="mobile-stack">Shared remarks<textarea className="mobile-textarea" name="notes" /></label>
          <label className="mobile-stack">Shared photos<input type="file" name="photo" className="mobile-input" accept="image/jpeg,image/png" multiple required={bulk === "rectify" ? config?.rectificationPhotoRequired : config?.desnagCompletionPhotoRequired} /></label>
          <div className="mobile-action-row"><button className="mobile-button" disabled={busy || !selected.length}>Apply to selected</button><button type="button" className="mobile-button secondary" disabled={busy} onClick={() => { setBulk(null); setSelected([]); }}>Cancel</button></div>
        </form>}
        {editor && <PointEditor key={`${editor.action}-${editor.item?.id ?? "new"}`} editor={editor} list={detail} vendors={vendors} config={config}
          suggestions={Object.values(visitedPoints).flat()} requiredPhoto={Boolean(requiredPhoto)} busy={busy}
          onCancel={() => { setEditor(null); setError(""); }}
          onSave={(save) => void run(async () => { await queue(await save(projectId, detail.id, stage, level)); setEditor(null); })} />}
        {closure && <form className="mobile-card mobile-card-pad mobile-stack" onSubmit={(event) => {
          event.preventDefault();
          if (!canClose || !signature) return;
          const fields = new FormData(event.currentTarget);
          if (!fields.has("confirmClosure")) return;
          void run(async () => {
            const body = { remarks: String(fields.get("remarks") || "").trim(), signatureData: signature, ...(closeWithoutPoints ? { closeWithoutPoints: true } : {}) };
            await queue({ id: snagOperationId(), created: new Date().toISOString(), action: "level closure",
              path: `/snag/${projectId}/rounds/${current.id}/levels/${level}/close`, body, photos: [], urls: [] });
            setClosure(false);
          });
        }}>
          <h3 className="mobile-title">{stageClosureLabel(current.canFinalCloseStage, current.verifierLevels?.at(-1)?.levelOrder, level)}</h3>
          {!signature && <Link to="/m/profile">Add your profile signature</Link>}
          {signature && <img className="mobile-signature-preview" src={signature.startsWith("data:") ? signature : getPublicFileUrl(signature)} alt="Your saved signature" />}
          <textarea className="mobile-textarea" name="remarks" aria-label="Closure remarks" placeholder="Closure remarks" disabled={busy} />
          <label className="mobile-snag-check"><input name="confirmClosure" type="checkbox" required disabled={busy} />{closeWithoutPoints ? "I confirm closing this level without any snag points." : "I confirm this level is ready for signed closure."}</label>
          <div className="mobile-action-row">
            <button type="button" className="mobile-button secondary" disabled={busy} onClick={() => setClosure(false)}>Cancel</button>
            <button className="mobile-button" disabled={busy || !signature}>Sign and close</button>
          </div>
        </form>}
        {!editor && !closure && !resetting && <>
        <h3 className="mobile-title">Snag Points · Round {stage}</h3>
        {!!points.length && !bulk && <div className="snag-filters">
          {["all", ...Object.keys(itemLabels)].map(status => <button key={status} type="button" aria-pressed={pointFilter === status} onClick={() => setPointFilter(status)}>
            {status === "all" ? "All" : itemLabels[status as keyof typeof itemLabels]} {points.filter(p => status === "all" || p.status === status).length}
          </button>)}
        </div>}
        {!points.length && <p className="mobile-card mobile-empty">No snag points recorded for this stage.</p>}
        {points.filter(item => bulk || pointFilter === "all" || item.status === pointFilter).map((item) => {
          const activeItem = thisStageActive && (item.verifierLevelOrder || 1) === level &&
            !waiting.some(job => job.item === item.id || job.action === "level closure" ||
              (Array.isArray(job.body.itemIds) && job.body.itemIds.includes(item.id)));
          const actionable = activeItem && !editor && !closure && !bulk && !resetting;
          const selectable = activeItem && (bulk === "rectify" ? item.status === "open" : bulk === "confirm" && item.status === "rectified");
          const actions: PointAction[] = !actionable ? [] : item.status === "open" && canUpdate ? current.canRectify ? ["rectify", "hold"] : ["hold"] :
            item.status === "rectified" && checker && current.canConfirmDesnag ? ["confirm", "reject"] : [];
          if (bulk && !selectable) return null;
          return <article className="snag-point-row" key={item.id}>
            {selectable && <label className="mobile-snag-check"><input type="checkbox" disabled={busy} checked={selected.includes(item.id)} onChange={(event) => {
              setSelected((ids) => event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id));
            }} /> Select {item.defectTitle}</label>}
            <button type="button" className="snag-choice" aria-expanded={expandedPoint === item.id} onClick={() => setExpandedPoint(expandedPoint === item.id ? null : item.id)}>
              <strong>{item.defectTitle}</strong><span className={`mobile-chip${item.status === "open" ? " warn" : ""}`}>{itemLabels[item.status]}</span><ChevronRight size={16}/>
            </button>
            <p className="mobile-subtitle">{[item.roomLabel, item.trade, `L${item.verifierLevelOrder || 1}`, item.vendorName || item.vendor?.name].filter(Boolean).join(" · ")}</p>
            {expandedPoint === item.id && <div className="mobile-stack">
            <PointHistory item={item} />
            {item.defectDescription && <p>{item.defectDescription}</p>}
            {item.rectificationNotes && <p>Rectification: {item.rectificationNotes}</p>}
            {item.lastNotSatisfactoryRemarks && <p>Last rejection: {item.lastNotSatisfactoryRemarks}</p>}
            {item.holdReason && <p>On hold: {item.holdReason}</p>}
            {item.closureRemarks && <p>De-snag: {item.closureRemarks}</p>}
            <PhotoStrip photos={item.beforePhotos} label="Snagged" />
            <PhotoStrip photos={item.afterPhotos} label="Rectified" />
            <PhotoStrip photos={item.closurePhotos} label="De-snag confirmed" />
            </div>}
            {!!actions.length && <div className="mobile-action-row">{actions.map((action) => <button key={action} className="mobile-button secondary" type="button" disabled={busy} onClick={() => setEditor({ action, item })}>{actionNames[action]}</button>)}</div>}
          </article>;
        })}
        </>}
      </>}
    </div>
  );
}

function stageClosureLabel(final: boolean | undefined, lastLevel: number | undefined, level: number) {
  return final || lastLevel === level ? "Final stage closure" : `Close level ${level}`;
}

type SavePoint = (project: number, list: number, stage: number, level: number) => Promise<Omit<PendingSnag, "owner" | "project" | "list" | "stage" | "level">>;

function PointEditor({ editor, list, vendors, config, suggestions, requiredPhoto, busy, onCancel, onSave }: {
  editor: Editor;
  list: SnagListDetail;
  vendors: SnagVendor[];
  config?: SnagProcessStepConfig;
  suggestions: SnagItemDetail[];
  requiredPhoto: boolean;
  busy: boolean;
  onCancel: () => void;
  onSave: (save: SavePoint) => void;
}) {
  const [activityId, setActivityId] = useState("");
  const [step, setStep] = useState(0);
  useEffect(() => {
    const back = (event: Event) => {
      if (photoToEdit !== null) setPhotoToEdit(null);
      else if (step) setStep(step - 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("snag-editor-back", back);
    return () => window.removeEventListener("snag-editor-back", back);
  });
  const [room, setRoom] = useState("");
  const [tradeName, setTradeName] = useState("");
  const [vendorQuery, setVendorQuery] = useState("");
  const [vendor, setVendor] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoToEdit, setPhotoToEdit] = useState<number | null>(null);
  const receipt = useRef(snagOperationId());
  const raise = editor.action === "raise";
  const needsReason = editor.action === "reject" || editor.action === "hold";
  const activities = config?.activities?.filter((activity) => activity.isActive) ?? [];
  const activity = activities.find((row) => String(row.id) === activityId);
  const activityName = (row: (typeof activities)[number]) => row.customActivityName || row.activity?.activityName || row.activity?.name || row.activity?.activityCode || "Activity";
  const commonPoints = activity?.commonPoints?.filter((point) => point.isActive) ?? [];
  const recentPoints = [...new Map(suggestions.filter((point) => !activity || point.trade === activityName(activity))
    .map((point) => [point.defectTitle.trim().toLowerCase(), point])).values()].slice(0, 15);
  return <form className="mobile-card mobile-card-pad mobile-stack" onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (raise && step !== 3) return;
    const roomId = Number(room) || undefined;
    const vendorId = Number(vendor) || undefined;
    const notes = String(form.get("notes") || "").trim();
    const pointTitle = title.trim();
    const trade = activity ? activityName(activity) : tradeName.trim() || "Others";
    const priority = String(form.get("priority") || "medium");
    if (photoToEdit !== null) return;
    onSave(async (projectId, listId, stage, level) => {
      if (raise && !pointTitle) throw { response: { data: { message: "Enter a snag point title." } } };
      if (needsReason && !notes) throw { response: { data: { message: "Enter a reason." } } };
      const id = editor.item?.id;
      const action = editor.action;
      const path = raise ? `/snag/${projectId}/lists/${listId}/rounds/${stage}/items` :
        `/snag/${projectId}/items/${id}/${action === "confirm" ? "close" : action === "reject" ? "reject-rectification" : action}`;
      const created = new Date().toISOString();
      const body = raise ? { operationId: receipt.current, expectedVerifierLevel: level, qualityRoomId: roomId,
        vendorId, defectTitle: pointTitle, defectDescription: description.trim(), trade, priority, clientActionAt: created }
        : action === "rectify" ? { rectificationNotes: notes, clientActionAt: created }
        : action === "hold" ? { holdReason: notes } : { remarks: notes, ...(action === "confirm" ? { clientActionAt: created } : {}) };
      return { id: receipt.current, created, action, path, body, item: id, photos, urls: [],
        photoKey: raise ? "beforePhotoUrls" : action === "rectify" ? "afterPhotoUrls" : action === "confirm" ? "closurePhotoUrls" : undefined };
    });
  }}>
    <h3 className="mobile-title">{raise ? "Raise Snag" : actionNames[editor.action]}</h3>
    {editor.item && <section className="snag-evidence">
      <strong>{editor.item.defectTitle}</strong>
      <p>{editor.item.roomLabel} · {editor.item.trade}</p>
      <p>{editor.item.defectDescription}</p>
      <PhotoStrip photos={editor.item.beforePhotos} label="Snagged" />
      <PhotoStrip photos={editor.item.afterPhotos} label="Rectified" />
      {editor.item.rectificationNotes && <p>{editor.item.rectificationNotes}</p>}
      <PointHistory item={editor.item} />
    </section>}
    <fieldset className="mobile-stack" disabled={busy}>
      {raise ? <>
        <div className="snag-steps">{["Room", "Activity", "Point", "Capture"].map((label, i) =>
          <button type="button" key={label} disabled={i > step} aria-current={i === step ? "step" : undefined} onClick={() => setStep(i)}>{label}</button>)}</div>
        {step === 0 && <>
          <strong>Select Room</strong>
          {[{id: 0, name: "Common area"}, ...(list.unit?.rooms || [])].map(row =>
            <button type="button" className="snag-choice" key={row.id} onClick={() => { setRoom(String(row.id)); setStep(1); }}>{row.name}<ChevronRight size={16}/></button>)}
        </>}
        {step === 1 && <>
          <strong>Select Activity</strong>
          {activities.map(row => <button type="button" className="snag-choice" key={row.id} onClick={() => {
            if (activityId !== String(row.id)) { setTitle(""); setDescription(""); }
            setActivityId(String(row.id)); setStep(2);
          }}><span>{activityName(row)}{row.description && <small>{row.description}</small>}</span><ChevronRight size={16}/></button>)}
          <button type="button" className="snag-choice" onClick={() => { setActivityId(""); setTitle(""); setDescription(""); setStep(2); }}>Custom Activity / Trade<ChevronRight size={16}/></button>
        </>}
        {step === 2 && <>
          <strong>{activity ? activityName(activity) : "Custom Activity / Trade"}</strong>
          {!activity && <input className="mobile-input" aria-label="Other activity" placeholder="Other activity" maxLength={120} value={tradeName} onChange={e => setTradeName(e.target.value)} />}
          {commonPoints.map(point => <button type="button" key={point.id} className="snag-choice" onClick={() => {
            setTitle(point.title); setDescription(point.description || ""); setStep(3);
          }}>{point.title}<ChevronRight size={16}/></button>)}
          {!!recentPoints.length && <strong>Previously raised points</strong>}
          {recentPoints.map(point => <button type="button" key={point.id} className="snag-choice" onClick={() => {
            setTitle(point.defectTitle); setDescription(point.defectDescription || ""); setStep(3);
          }}>{point.defectTitle}<ChevronRight size={16}/></button>)}
          <button type="button" className="snag-choice" onClick={() => { setTitle(""); setDescription(""); setStep(3); }}>Custom point<ChevronRight size={16}/></button>
        </>}
        {step === 3 && <>
        <small>{list.unit?.rooms?.find(r => String(r.id) === room)?.name || "Common area"} · {activity ? activityName(activity) : tradeName || "Others"}</small>
        <label className="mobile-login-field">Point title<input className="mobile-input" required maxLength={255} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="mobile-login-field">Description<textarea className="mobile-textarea" value={description} onChange={(event) => setDescription(event.target.value)} /></label>
        <input className="mobile-input" placeholder="Search vendors" aria-label="Search vendors" value={vendorQuery} onChange={e => setVendorQuery(e.target.value)} />
        <label className="mobile-login-field">Vendor<select className="mobile-select" value={vendor} onChange={e => setVendor(e.target.value)}><option value="">No vendor</option>{vendors.filter(v => String(v.id) === vendor || v.name.toLowerCase().includes(vendorQuery.toLowerCase())).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
        <label className="mobile-login-field">Priority<select className="mobile-select" name="priority" defaultValue="medium">
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option>
        </select></label>
        </>}
      </> : <label className="mobile-login-field">{needsReason ? "Reason" : "Remarks"}<textarea className="mobile-textarea" name="notes" required={needsReason} /></label>}
      {!needsReason && (!raise || step === 3) && <>
        <strong>Photos ({requiredPhoto ? "required" : "optional"})</strong>
        <div className="mobile-action-row">{["Camera", "Gallery"].map(label => <label key={label} className="mobile-button secondary">{label}
          <input className="snag-file" type="file" accept="image/jpeg,image/png" capture={label === "Camera" ? "environment" : undefined} multiple={label === "Gallery"} onChange={event => {
            const files = Array.from(event.target.files || []); setPhotos(prev => [...prev, ...files]); event.target.value = "";
          }} /></label>)}</div>
        {photos.map((file, index) => <div className="mobile-row" key={index}><span>{file.name}</span><button type="button" className="mobile-button secondary" onClick={() => setPhotoToEdit(index)}>Annotate</button><button type="button" aria-label="Remove photo" onClick={() => setPhotos(prev => prev.filter((_,i) => i !== index))}>Remove</button></div>)}
      </>}
    </fieldset>
    {photoToEdit !== null && photos[photoToEdit] && <Suspense fallback={<p role="status">Loading annotation tools…</p>}>
      <SnagPhotoEditor file={photos[photoToEdit]} onCancel={() => setPhotoToEdit(null)} onComplete={(blob) => {
        const ext = blob.type === "image/jpeg" ? "jpg" : "png";
        setPhotos((rows) => rows.map((file, index) => index === photoToEdit
          ? new File([blob], `${file.name.replace(/\.[^.]+$/, "")}-marked.${ext}`, { type: blob.type }) : file));
        setPhotoToEdit(null);
      }} />
    </Suspense>}
    <div className="mobile-action-row"><button className="mobile-button secondary" type="button" disabled={busy} onClick={raise && step ? () => setStep(step - 1) : onCancel}>{raise && step ? "Back" : "Cancel"}</button>
      {(!raise || step === 3) && <button className="mobile-button" disabled={busy || photoToEdit !== null || (requiredPhoto && !photos.length)}>{busy ? "Saving..." : raise ? "Save Snag Point" : actionNames[editor.action]}</button>}</div>
  </form>;
}
