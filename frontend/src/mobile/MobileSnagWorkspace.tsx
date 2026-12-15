import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, FileDown, Plus, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import api from "../api/axios";
import { getPublicFileUrl } from "../api/baseUrl";
import { PermissionCode } from "../config/permissions";
import { useAuth } from "../context/AuthContext";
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

async function uploadPointPhoto(file: File) {
  const body = new FormData();
  body.append("file", file);
  const { data } = await api.post("/files/upload", body);
  const url = data?.url || data?.path || data?.fileUrl;
  if (typeof url !== "string" || !url) throw new Error("Upload returned no file URL");
  return url;
}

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
  const [location, setLocation] = useState("");
  const [customerReady, setCustomerReady] = useState(false);
  const [unit, setUnit] = useState<SnagUnitSummary | null>(null);
  const [detail, setDetail] = useState<SnagListDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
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
  const locations = [...new Set(units.map((row) => [row.blockLabel, row.towerLabel, row.floorLabel].filter(Boolean).join(" / ")))].filter(Boolean).sort();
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
  const closeWithoutPoints = !activePoints.length;
  const canClose = thisStageActive && checker && (closeWithoutPoints
    ? Boolean((current as typeof current & { canCloseWithoutPoints?: boolean })?.canCloseWithoutPoints ?? current?.activeVerifierLevel?.isActive)
    : Boolean(current?.canCloseLevel && activePoints.every((item) => item.status === "closed")));
  const config = (detail?.processSteps || activeSteps).find((step) => step.workflowSerialNo === stage);
  const requiredPhoto = editor?.action === "raise" ? config?.raisePhotoRequired :
    editor?.action === "rectify" ? config?.rectificationPhotoRequired :
    editor?.action === "confirm" ? config?.desnagCompletionPhotoRequired : false;

  useEffect(() => {
    if (!projectId || !canRead) return;
    let live = true;
    snagService.listUnits(projectId).then((rows) => { if (live) setUnits(rows); })
      .catch((err) => { if (live) setError(messageFor(err)); })
      .finally(() => { if (live) setLoading(false); });
    if (hasPermission(PermissionCode.QUALITY_SNAG_CONFIG_READ)) {
      snagService.listProcessSteps(projectId).then((rows) => { if (live) setSteps(rows); }).catch(() => undefined);
    }
    if (canApprove) {
      snagService.listVendors(projectId).then((rows) => { if (live) setVendors(rows); }).catch(() => undefined);
      api.get("/users/me/signature").then(({ data }) => { if (live) setSignature(data?.signatureData || null); }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [projectId, canRead, canApprove, hasPermission]);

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
      const next = row.snagListId ? await snagService.getList(projectId, row.snagListId) : null;
      setUnit(row);
      setDetail(null);
      if (next) acceptDetail(next);
    });
  }

  if (!canRead) return <p className="mobile-card mobile-card-pad">You don’t have access to this snag register.</p>;
  if (!projectId) return <p className="mobile-card mobile-card-pad">Select a project first.</p>;

  if (!unit) return (
    <div className="mobile-stack mobile-snag">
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
        <button className={customerReady ? "active" : ""} aria-pressed={customerReady} disabled={busy} onClick={() => setCustomerReady(true)}>Customer inspection ready</button>
      </div>
      <div className="mobile-grid-2">
        <input className="mobile-input" aria-label="Find unit" placeholder="Find unit" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select className="mobile-select" aria-label="Location" value={location} onChange={(event) => setLocation(event.target.value)}>
          <option value="">All locations</option>
          {locations.map((name) => <option key={name}>{name}</option>)}
        </select>
      </div>
      {error && <p className="mobile-chip danger" role="alert">{error}</p>}
      {loading ? <p role="status">Loading units...</p> : (() => {
        const visible = units.filter((row) => {
          const path = [row.blockLabel, row.towerLabel, row.floorLabel].filter(Boolean).join(" / ");
          return (!customerReady || row.overallStatus === "handover_ready") &&
            (!location || location === path) && `${row.unitLabel} ${path}`.toLowerCase().includes(query.trim().toLowerCase());
        });
        return visible.length ? <div className="mobile-snag-units">
          {visible.map((row) => <button className="mobile-project-row" type="button" key={row.qualityUnitId} disabled={busy} onClick={() => {
            if (customerReady) setStage(row.currentRound);
            openUnit(row);
          }}>
            <span><strong>{row.unitLabel}</strong><small>{[row.blockLabel, row.towerLabel, row.floorLabel].filter(Boolean).join(" / ")}</small></span>
            <span className="mobile-chip">{customerReady ? "Customer ready" : stateFor(row, stage)}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>)}
        </div> : <p className="mobile-card mobile-empty">No units match these filters.</p>;
      })()}
      </>}
      {showAnalytics && error && <p className="mobile-chip danger" role="alert">{error}</p>}
    </div>
  );

  const readiness = canCreate && ((!detail && stage === 1) ||
    (detail?.overallStatus === "released" && stage === detail.currentRound + 1));
  const name = stageOptions.find((option) => option.order === stage)?.name || `Snag Stage ${stage}`;
  const nextStage = detail?.overallStatus === "released"
    ? stageOptions.find((option) => option.order === detail.currentRound + 1) : undefined;
  const canRaise = thisStageActive && checker && (current?.canRaiseSnag ||
    (!!current && ["open", "approval_pending", "approved", "rejected"].includes(current.desnagPhaseStatus)));
  return (
    <div className="mobile-stack mobile-snag">
      <div className="mobile-row">
        <button className="mobile-button secondary" disabled={busy} onClick={() => { setUnit(null); setDetail(null); setError(""); setEditor(null); setClosure(false); setBulk(null); setSelected([]); setResetting(false); }}><ArrowLeft size={16} /> Units</button>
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
          {canRaise && <button className="mobile-button" disabled={busy} onClick={() => setEditor({ action: "raise" })}><Plus size={17} /> Add snag point</button>}
          {canClose && <button className="mobile-button secondary" disabled={busy} onClick={() => setClosure(true)}>{stageClosureLabel(current.canFinalCloseStage, current.verifierLevels?.at(-1)?.levelOrder, level)}</button>}
          {thisStageActive && canUpdate && activePoints.some((point) => point.status === "open") && <button className="mobile-button secondary" disabled={busy} onClick={() => { setBulk("rectify"); setSelected([]); }}>Bulk rectify</button>}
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
            const urls = await Promise.all(files.map(uploadPointPhoto));
            if (bulk === "confirm") {
              acceptDetail(await snagService.bulkCloseItems(projectId, detail.id, stage, { itemIds: selected, closurePhotoUrls: urls, remarks: notes }));
            } else {
              // Individual rectification has the maker permission; the bulk endpoint also requires checker assignment.
              for (const id of selected) {
                acceptDetail(await snagService.rectifyItem(projectId, id, { rectificationNotes: notes, afterPhotoUrls: urls }));
                setSelected((previous) => previous.filter((value) => value !== id));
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
          onSave={(save) => void run(async () => { acceptDetail(await save(projectId, detail.id, stage, level)); setEditor(null); })} />}
        {closure && <form className="mobile-card mobile-card-pad mobile-stack" onSubmit={(event) => {
          event.preventDefault();
          if (!canClose || !signature) return;
          const fields = new FormData(event.currentTarget);
          if (!fields.has("confirmClosure")) return;
          void run(async () => {
            const body = { remarks: String(fields.get("remarks") || "").trim(), signatureData: signature, ...(closeWithoutPoints ? { closeWithoutPoints: true } : {}) };
            const { data } = await api.post<SnagListDetail>(`/snag/${projectId}/rounds/${current.id}/levels/${level}/close`, body);
            acceptDetail(data); setClosure(false);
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
        {!points.length && <p className="mobile-card mobile-empty">No snag points recorded for this stage.</p>}
        {points.map((item) => {
          const activeItem = thisStageActive && (item.verifierLevelOrder || 1) === level;
          const actionable = activeItem && !editor && !closure && !bulk && !resetting;
          const selectable = activeItem && (bulk === "rectify" ? item.status === "open" : bulk === "confirm" && item.status === "rectified");
          const actions: PointAction[] = !actionable ? [] : item.status === "open" && canUpdate ? ["rectify", "hold"] :
            item.status === "rectified" && checker && current.canConfirmDesnag ? ["confirm", "reject"] : [];
          return <article className="mobile-card mobile-card-pad mobile-stack" key={item.id}>
            {selectable && <label className="mobile-snag-check"><input type="checkbox" disabled={busy} checked={selected.includes(item.id)} onChange={(event) => {
              setSelected((ids) => event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id));
            }} /> Select {item.defectTitle}</label>}
            <div className="mobile-row"><h3 className="mobile-title">{item.defectTitle}</h3><span className={`mobile-chip${item.status === "open" ? " warn" : ""}`}>{itemLabels[item.status]}</span></div>
            <p className="mobile-subtitle">{[item.roomLabel, item.trade, `L${item.verifierLevelOrder || 1}`, item.vendorName || item.vendor?.name].filter(Boolean).join(" · ")}</p>
            {item.raisedAt && <small>Raised {new Date(item.raisedAt).toLocaleString()}</small>}
            {item.defectDescription && <p>{item.defectDescription}</p>}
            {item.rectificationNotes && <p>Rectification: {item.rectificationNotes}</p>}
            {item.lastNotSatisfactoryRemarks && <p>Last rejection: {item.lastNotSatisfactoryRemarks}</p>}
            {item.holdReason && <p>On hold: {item.holdReason}</p>}
            {item.closureRemarks && <p>De-snag: {item.closureRemarks}</p>}
            <PhotoStrip photos={item.beforePhotos} label="Snagged" />
            <PhotoStrip photos={item.afterPhotos} label="Rectified" />
            <PhotoStrip photos={item.closurePhotos} label="De-snag confirmed" />
            {!!actions.length && <div className="mobile-action-row">{actions.map((action) => <button key={action} className="mobile-button secondary" type="button" disabled={busy} onClick={() => setEditor({ action, item })}>{actionNames[action]}</button>)}</div>}
          </article>;
        })}
      </>}
    </div>
  );
}

function stageClosureLabel(final: boolean | undefined, lastLevel: number | undefined, level: number) {
  return final || lastLevel === level ? "Final stage closure" : `Close level ${level}`;
}

type SavePoint = (project: number, list: number, stage: number, level: number) => Promise<SnagListDetail>;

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
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoToEdit, setPhotoToEdit] = useState<number | null>(null);
  const receipt = useRef<{ fingerprint: string; operationId: string; urls: Map<File, string>; files: File[] } | null>(null);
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
    const roomId = Number(form.get("room")) || undefined;
    const vendorId = Number(form.get("vendor")) || undefined;
    const notes = String(form.get("notes") || "").trim();
    const pointTitle = title.trim();
    const trade = activity ? activityName(activity) : String(form.get("trade") || "").trim() || "Others";
    const priority = String(form.get("priority") || "medium");
    if (photoToEdit !== null) return;
    onSave(async (projectId, listId, stage, level) => {
      if (raise && !pointTitle) throw { response: { data: { message: "Enter a snag point title." } } };
      if (needsReason && !notes) throw { response: { data: { message: "Enter a reason." } } };
      const fingerprint = JSON.stringify([roomId, vendorId, notes, pointTitle, trade, priority, description.trim(), level]);
      const prior = receipt.current;
      const same = prior && prior.fingerprint === fingerprint && photos.length === prior.files.length && photos.every((file, i) => file === prior.files[i]);
      const request = same ? prior : { fingerprint, operationId: raise ? snagOperationId() : "", urls: new Map<File, string>(), files: photos };
      receipt.current = request;
      for (const file of photos) {
        if (request.urls.has(file)) continue;
        request.urls.set(file, await uploadPointPhoto(file));
      }
      const urls = photos.map((file) => request.urls.get(file)!);
      if (raise) {
        const { data } = await api.post<SnagListDetail>(`/snag/${projectId}/lists/${listId}/rounds/${stage}/items`, {
          operationId: request.operationId, expectedVerifierLevel: level, qualityRoomId: roomId,
          vendorId, defectTitle: pointTitle, defectDescription: description.trim(), trade, priority, beforePhotoUrls: urls,
        });
        return data;
      }
      const id = editor.item!.id;
      if (editor.action === "rectify") return snagService.rectifyItem(projectId, id, { rectificationNotes: notes, afterPhotoUrls: urls });
      if (editor.action === "confirm") return snagService.closeItem(projectId, id, { remarks: notes, closurePhotoUrls: urls });
      if (editor.action === "reject") return snagService.rejectRectification(projectId, id, { remarks: notes });
      return snagService.holdItem(projectId, id, notes);
    });
  }}>
    <h3 className="mobile-title">{actionNames[editor.action]}</h3>
    <fieldset className="mobile-stack" disabled={busy}>
      {raise ? <>
        <label className="mobile-login-field">Room<select className="mobile-select" name="room"><option value="">Common area</option>{list.unit?.rooms?.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label>
        <label className="mobile-login-field">Activity<select className="mobile-select" value={activityId} onChange={(event) => setActivityId(event.target.value)}><option value="">Others</option>{activities.map((row) => <option key={row.id} value={row.id}>{activityName(row)}</option>)}</select></label>
        {activity?.description && <div className="mobile-quality-entry">
          <strong>Activity Description</strong>
          <p style={{ whiteSpace: "pre-wrap" }}>{activity.description}</p>
        </div>}
        {!activity && <input className="mobile-input" aria-label="Other activity" placeholder="Other activity" name="trade" maxLength={120} />}
        {!!commonPoints.length && <label className="mobile-login-field">Common point<select key={activityId} className="mobile-select" defaultValue="" onChange={(event) => {
          const selected = commonPoints.find((point) => String(point.id) === event.target.value);
          setTitle(selected?.title || ""); setDescription(selected?.description || "");
        }}><option value="">Custom point</option>{commonPoints.map((point) => <option key={point.id} value={point.id}>{point.title}</option>)}</select></label>}
        {!!recentPoints.length && <label className="mobile-login-field">Previously raised points<select className="mobile-select" value="" onChange={(event) => {
          const match = recentPoints.find((point) => String(point.id) === event.target.value);
          if (match) { setTitle(match.defectTitle); setDescription(match.defectDescription || ""); }
        }}><option value="">Choose a suggestion</option>{recentPoints.map((point) => <option key={point.id} value={point.id}>{point.defectTitle}</option>)}</select></label>}
        <label className="mobile-login-field">Point title<input className="mobile-input" required maxLength={255} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="mobile-login-field">Description<textarea className="mobile-textarea" value={description} onChange={(event) => setDescription(event.target.value)} /></label>
        <label className="mobile-login-field">Vendor<select className="mobile-select" name="vendor"><option value="">No vendor</option>{vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}</select></label>
        <label className="mobile-login-field">Priority<select className="mobile-select" name="priority" defaultValue="medium">
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option>
        </select></label>
      </> : <label className="mobile-login-field">{needsReason ? "Reason" : "Remarks"}<textarea className="mobile-textarea" name="notes" required={needsReason} /></label>}
      {!needsReason && <label className="mobile-login-field">Photos ({requiredPhoto ? "required" : "optional"})<input className="mobile-input" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" multiple required={requiredPhoto && !photos.length} onChange={(event) => setPhotos(Array.from(event.target.files || []))} /></label>}
      {photos.map((file, index) => <div className="mobile-row" key={index}><span>{file.name}</span><button type="button" className="mobile-button secondary" onClick={() => setPhotoToEdit(index)}>Annotate</button></div>)}
    </fieldset>
    {photoToEdit !== null && photos[photoToEdit] && <Suspense fallback={<p role="status">Loading annotation tools…</p>}>
      <SnagPhotoEditor file={photos[photoToEdit]} onCancel={() => setPhotoToEdit(null)} onComplete={(blob) => {
        const ext = blob.type === "image/jpeg" ? "jpg" : "png";
        setPhotos((rows) => rows.map((file, index) => index === photoToEdit
          ? new File([blob], `${file.name.replace(/\.[^.]+$/, "")}-marked.${ext}`, { type: blob.type }) : file));
        setPhotoToEdit(null);
      }} />
    </Suspense>}
    <div className="mobile-action-row"><button className="mobile-button secondary" type="button" disabled={busy} onClick={onCancel}>Cancel</button><button className="mobile-button" disabled={busy || photoToEdit !== null}>{busy ? "Saving..." : actionNames[editor.action]}</button></div>
  </form>;
}
