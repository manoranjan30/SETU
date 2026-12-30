import { Children, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Download, FileText, Search } from "lucide-react";
import api from "../api/axios";
import { getPublicFileUrl } from "../api/baseUrl";
import { useAuth } from "../context/AuthContext";
import { displayDate } from "../utils/display-date";
import { downloadBlob, sanitizeFileName } from "../utils/file-download.utils";
import { issueTrackerService, type IssueTrackerIssue } from "../services/issueTracker.service";
import type { ExecutionBreakdown } from "../services/execution.service";
import { qualityError } from "./MobileQualityCards";

type Row = Record<string, any>;
export type FieldPage = "schedule" | "work-orders" | "micro" | "issues" | "design" | "progress-entry" | "progress-approvals" | "progress-history" | "tower" | "labor" | "ehs-registers";
const rows = (value: any): Row[] => [value, value?.data, value?.items].find(Array.isArray) ?? [];
const asOf = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const card = "mobile-card mobile-card-pad mobile-stack";
const btn = "mobile-button secondary";
const fieldRow = "mobile-project-row mobile-field-row";

function useData(path: string | null, revision = 0): { data?: any; error?: string } {
  const [state, setState] = useState<{ key: string; data?: any; error?: string }>({ key: "" });
  const key = `${path}:${revision}`;
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.get(path, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setState({ key, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setState({ key, error: qualityError(error, "Could not load records.") });
    });
    return () => controller.abort();
  }, [path, key]);
  return state.key === key ? state : {};
}

function Load({ data, empty = "No records found.", children }: { data: ReturnType<typeof useData>; empty?: string; children: ReactNode }) {
  if (data.error) return <p className={card} role="alert">{data.error}</p>;
  if (data.data === undefined) return <p className={card} role="status">Loading…</p>;
  return <>{Children.toArray(children).length ? children : <p className={card}>{empty}</p>}</>;
}

function SearchBox({ value, set }: { value: string; set: (value: string) => void }) {
  return <label className="mobile-search-card"><Search size={16} /><input type="search" aria-label="Search records" placeholder="Search records" value={value} onChange={(e) => set(e.target.value)} /></label>;
}

function Select({ label, value, set, options, blank }: { label: string; value: string; set: (v: string) => void; options: [string, string][]; blank?: string }) {
  return <label className="mobile-stack">{label}<select aria-label={label} className="mobile-select" value={value} onChange={(e) => set(e.target.value)}>
    {blank && <option value="">{blank}</option>}
    {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
  </select></label>;
}

function matches(row: unknown[], term: string) {
  return row.some((value) => String(value ?? "").toLowerCase().includes(term.trim().toLowerCase()));
}

function Schedule({ project }: { project: number }) {
  const { hasPermission } = useAuth();
  const baseAllowed = hasPermission("WBS.ACTIVITY.READ");
  const versions = useData(hasPermission("SCHEDULE.VERSION.READ") ? `/planning/${project}/versions` : null);
  const [selection, setVersion] = useState("");
  const [term, setTerm] = useState("");
  const version = selection || (!baseAllowed ? String(rows(versions.data)[0]?.id ?? "") : "");
  const data = useData(version ? `/planning/versions/${version}/activities` : baseAllowed ? `/projects/${project}/wbs/activities` : null);
  const list = rows(data.data).map((row) => row.activity ? {
    ...row.activity, startDatePlanned: row.startDate, finishDatePlanned: row.finishDate,
  } : row).filter((row) => matches([row.activityCode, row.activityName, row.wbsNode?.wbsName], term));
  return <div className="mobile-stack">
    <Select label="Schedule version" value={version} set={setVersion} blank={baseAllowed ? "Base schedule" : undefined} options={rows(versions.data).map((row) => [String(row.id), row.versionName || row.name || `Version ${row.versionNo ?? row.id}`])} />
    {versions.error && <p role="alert">{versions.error}</p>}
    <SearchBox value={term} set={setTerm} />
    {!baseAllowed && !version ? <Load data={versions} empty="No schedule revisions found.">{null}</Load> : <Load data={data}>{list.length ? list.map((row) => <article className={card} key={row.id}>
      <strong>{row.activityCode} · {row.activityName || row.name}</strong>
      <span>{row.wbsNode?.wbsName || row.wbsPath || row.locationPath}</span>
      <small>{displayDate(row.startDatePlanned || row.plannedStart)} → {displayDate(row.finishDatePlanned || row.plannedFinish)}</small>
      <span className="mobile-chip">{row.status || "Not started"}{row.percentComplete != null ? ` · ${row.percentComplete}%` : ""}</span>
    </article>) : null}</Load>}
  </div>;
}

function WorkOrders({ project }: { project: number }) {
  const { hasPermission } = useAuth();
  const list = useData(`/workdoc/${project}/work-orders`);
  const [id, setId] = useState("");
  const [term, setTerm] = useState("");
  const [revision, reload] = useState(0);
  const [selection, selectItem] = useState<number | null>(null);
  const [activityId, setActivityId] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const detail = useData(id ? `/workdoc/work-orders/${id}` : null);
  const links = useData(id && hasPermission("PLANNING.MATRIX.READ") ? `/planning/${project}/wo-mapper/mappings` : null, revision);
  const choices = useData(selection && hasPermission("WBS.ACTIVITY.READ") ? `/projects/${project}/wbs/activities` : null);
  const canEdit = hasPermission("PLANNING.MATRIX.UPDATE") && hasPermission("PLANNING.MATRIX.READ");
  const order = detail.data;
  async function saveLink(workOrderItemId: number, unlink = false) {
    if (!canEdit || busy || (!unlink && !activityId)) return;
    if (unlink && !window.confirm("Remove all schedule links for this item?")) return;
    setBusy(true); setNotice("");
    try {
      await api.post(unlink ? "/planning/unlink-wo" : "/planning/distribute-wo", {
        workOrderItemId, ...(unlink ? {} : { activityId: Number(activityId), quantity: -1, mappingType: "DIRECT" }),
      });
      selectItem(null); setActivityId(""); reload((r) => r + 1);
      setNotice(unlink ? "Schedule links removed." : "Schedule link saved.");
    } catch (error) { setNotice(qualityError(error, "Could not update the schedule link.")); }
    finally { setBusy(false); }
  }
  return <div className="mobile-stack">
    {notice && <p role="status">{notice}</p>}
    {!id ? <><SearchBox value={term} set={setTerm} /><Load data={list}>{rows(list.data).filter((row) => matches([row.woNumber, row.vendor?.name, row.status], term)).map((row) =>
      <button type="button" className={fieldRow} key={row.id} onClick={() => setId(String(row.id))}>
        <span className="mobile-field-row-label"><strong>{row.woNumber}</strong><small>{row.vendor?.name}</small></span><span className="mobile-chip">{row.status}</span>
      </button>)}</Load></> : <>
      <button type="button" className={btn} disabled={busy} onClick={() => { setId(""); selectItem(null); setActivityId(""); setNotice(""); }}>Back to work orders</button>
      <Load data={detail}>{order && <>
        <section className={card}><strong>{order.woNumber}</strong><span>{order.vendor?.name}</span><small>Valid until {displayDate(order.orderValidityEnd)}</small></section>
        {rows(order.items).map((item) => {
          const mapped = rows(links.data).filter((link) => Number(link.workOrderItemId) === Number(item.id));
          const leaf = !rows(order.items).some((child) => Number(child.parentWorkOrderItemId) === Number(item.id));
          return <article className={card} key={item.id}><strong>{item.description || item.itemDescription || item.itemCode || `Item ${item.id}`}</strong>
            <small>{item.allocatedQty ?? item.quantity ?? item.orderedQty ?? ""} {item.uom || item.unit || ""}</small>
            {mapped.map((link) => <span key={link.id}>{link.activityName || `Activity #${link.activityId}`}</span>)}
            {canEdit && leaf && links.data && <div className="mobile-action-row">
              {hasPermission("WBS.ACTIVITY.READ") && <button type="button" className={btn} disabled={busy} onClick={() => { selectItem(item.id); setActivityId(""); }}>{mapped.length ? "Change schedule link" : "Link to schedule"}</button>}
              {!!mapped.length && <button type="button" className={btn} disabled={busy} onClick={() => void saveLink(item.id, true)}>Remove links</button>}
            </div>}
            {selection === item.id && <Load data={choices}>
              <Select label="Schedule activity" value={activityId} set={setActivityId} blank="Select activity" options={rows(choices.data).map((row) => [String(row.id), [row.activityCode, row.activityName].filter(Boolean).join(" · ")])} />
              <button className="mobile-button" type="button" disabled={busy || !activityId} onClick={() => void saveLink(item.id)}>Save link</button>
            </Load>}
          </article>;
        })}
        {links.error && <small role="alert">Schedule linkages: {links.error}</small>}
      </>}</Load>
    </>}
  </div>;
}

function MicroSchedules({ project }: { project: number }) {
  const [selected, setSelected] = useState("");
  const [revision, refresh] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [microActivity, setMicroActivity] = useState("");
  const [addingLog, setAddingLog] = useState(false);
  const { hasPermission } = useAuth();
  const data = useData(`/micro-schedules/project/${project}`, revision);
  const activities = useData(selected && hasPermission("MICRO.ACTIVITY.READ") ? `/micro-schedules/${selected}/activities` : null, revision);
  const logs = useData(selected && hasPermission("MICRO.LOG.READ") ? `/micro-schedules/${selected}/logs/today` : null, revision);
  const activityLogs = useData(microActivity && hasPermission("MICRO.LOG.READ") ? `/micro-schedules/activities/${microActivity}/logs` : null, revision);
  const selectedRow = rows(data.data).find((row) => String(row.id) === selected);
  const action = async (operation: string) => {
    setBusy(true); setMessage("");
    try { await api.post(`/micro-schedules/${selected}/${operation}`); refresh((r) => r + 1); }
    catch (error) { setMessage(qualityError(error, "Could not update the look-ahead plan.")); }
    finally { setBusy(false); }
  };
  return <div className="mobile-stack">
    <Load data={data}>{rows(data.data).length ? <Select label="Look-ahead plan" value={selected} set={(id) => { setSelected(id); setMicroActivity(""); setAddingLog(false); setMessage(""); }} blank="Select plan"
      options={rows(data.data).map((row) => [String(row.id), row.name || row.title || row.scheduleName || `Plan #${row.id}`])} /> : null}</Load>
    {selectedRow && <section className={card}><strong>{selectedRow.name || selectedRow.title || selectedRow.scheduleName}</strong><span>{selectedRow.status}</span>
      <small>{displayDate(selectedRow.startDate || selectedRow.plannedStart)} → {displayDate(selectedRow.endDate || selectedRow.plannedFinish)}</small>
      <div className="mobile-action-row">
        {selectedRow.status === "DRAFT" && hasPermission("MICRO.SCHEDULE.SUBMIT") && <button className="mobile-button" disabled={busy} onClick={() => void action("submit")}>Submit</button>}
        {selectedRow.status === "SUBMITTED" && hasPermission("MICRO.SCHEDULE.APPROVE") && <button className="mobile-button" disabled={busy} onClick={() => void action("approve")}>Approve</button>}
      </div></section>}
    {message && <p role="alert">{message}</p>}
    {selected && <>{hasPermission("MICRO.ACTIVITY.READ") && <><h3 className="mobile-section-title">Activities</h3><Load data={activities}>{rows(activities.data).map((row) => <article className={card} key={row.id}><strong>{row.name || row.activityName || row.description}</strong><span>{row.status}</span><small>{row.actualQty ?? row.executedQty ?? 0} / {row.plannedQty ?? row.allocatedQty ?? "—"}</small>
      {(hasPermission("MICRO.LOG.READ") || hasPermission("MICRO.LOG.CREATE")) && <button type="button" className={btn} disabled={busy} onClick={() => { setAddingLog(false); setMicroActivity(microActivity === String(row.id) ? "" : String(row.id)); }}>Daily logs</button>}
      {microActivity === String(row.id) && <>
        {hasPermission("MICRO.LOG.READ") && <Load data={activityLogs}>{rows(activityLogs.data).map((log) => <p key={log.id}>{displayDate(log.logDate)} · Quantity {log.qtyDone}{log.remarks ? ` · ${log.remarks}` : ""}</p>)}</Load>}
        {hasPermission("MICRO.LOG.CREATE") && (addingLog ? <form className="mobile-stack" onSubmit={async (event) => {
          event.preventDefault(); if (busy) return;
          const form = new FormData(event.currentTarget);
          setBusy(true); setMessage("");
          try {
            await api.post("/micro-schedules/logs", {
              microActivityId: Number(microActivity), logDate: form.get("date"), qtyDone: Number(form.get("quantity")),
              manpowerCount: Number(form.get("manpower") || 0), equipmentHours: Number(form.get("equipment") || 0),
              remarks: String(form.get("remarks") || "").trim(),
            });
            refresh((n) => n + 1); setAddingLog(false);
          } catch (error) { setMessage(qualityError(error, "Could not save the daily log.")); }
          finally { setBusy(false); }
        }}>
          <label className="mobile-stack">Log date<input className="mobile-input" name="date" type="date" defaultValue={asOf()} required /></label>
          <label className="mobile-stack">Quantity completed<input className="mobile-input" name="quantity" type="number" min="0" step="any" required /></label>
          <label className="mobile-stack">Manpower<input className="mobile-input" name="manpower" type="number" min="0" /></label>
          <label className="mobile-stack">Equipment hours<input className="mobile-input" name="equipment" type="number" min="0" step="any" /></label>
          <label className="mobile-stack">Remarks<textarea className="mobile-textarea" name="remarks" /></label>
          <div className="mobile-action-row"><button className="mobile-button" disabled={busy}>Save daily log</button><button type="button" className={btn} disabled={busy} onClick={() => setAddingLog(false)}>Cancel</button></div>
        </form> : <button type="button" className="mobile-button" disabled={busy} onClick={() => setAddingLog(true)}>Add daily log</button>)}
      </>}
    </article>)}</Load></>}
      {hasPermission("MICRO.LOG.READ") && <><h3 className="mobile-section-title">Today’s logs</h3><Load data={logs}>{rows(logs.data).map((row) => <article className={card} key={row.id}><strong>{row.microActivity?.name || row.activityName || `Log #${row.id}`}</strong><span>{row.qtyDone ?? row.executedQty ?? row.quantity} · {displayDate(row.date || row.logDate)}</span></article>)}</Load></>}
    </>}
  </div>;
}

function Drawings({ project }: { project: number }) {
  const { hasPermission } = useAuth();
  const [category, setCategory] = useState("");
  const [term, setTerm] = useState("");
  const [selected, setSelected] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const categories = useData(hasPermission("DESIGN.CATEGORY.READ") ? "/design/categories" : null);
  const data = useData(`/design/${project}/register${category ? `?categoryId=${category}` : ""}`);
  const revisions = useData(selected ? `/design/${project}/register/${selected.id}/revisions` : null);
  async function file(revision: Row, preview = false) {
    if (!selected) return;
    const target = preview ? window.open("about:blank", "_blank") : null;
    setBusy(true); setMessage("");
    try {
      const res = await api.get<Blob>(`/design/${project}/${preview ? "preview" : "download"}/${revision.id}`, { responseType: "blob" });
      if (target) {
        const url = URL.createObjectURL(res.data);
        target.opener = null;
        target.location.replace(url);
        window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
      } else {
        const header = String(res.headers["content-disposition"] || "");
        const name = /filename="([^"]+)"/i.exec(header)?.[1] || revision.fileName ||
          revision.filePath?.split("/").pop() || `${selected.drawingNumber}-${revision.revisionNumber}`;
        downloadBlob(res.data, sanitizeFileName(name));
      }
      await api.post(`/design/${project}/register/${selected.id}/open`).catch(() => undefined);
    } catch (error) { target?.close(); setMessage(qualityError(error, "Could not open this drawing revision.")); }
    finally { setBusy(false); }
  }
  return <div className="mobile-stack">
    {message && <p role="alert">{message}</p>}
    {!selected ? <>
      {!!rows(categories.data).length && <Select label="Category" value={category} set={setCategory} blank="All categories" options={rows(categories.data).map((row) => [String(row.id), row.name])} />}
      <SearchBox value={term} set={setTerm} />
      <Load data={data}>{rows(data.data).filter((row) => matches([row.drawingNumber, row.title, row.drawingTitle, row.category?.name], term)).map((row) =>
        <button type="button" className={fieldRow} key={row.id} onClick={() => { setSelected(row); setMessage(""); }}>
          <span className="mobile-field-row-label"><strong>{row.drawingNumber}</strong><small>{row.title || row.drawingTitle}</small></span><span className="mobile-chip">{row.currentRevision?.revisionNumber || "No revision"}</span>
        </button>)}</Load>
    </> : <>
      <button type="button" className={btn} onClick={() => setSelected(null)}>Back to drawings</button>
      <section className={card}><strong>{selected.drawingNumber}</strong><span>{selected.title || selected.drawingTitle}</span></section>
      <Load data={revisions}>{rows(revisions.data).map((row) => <article className={card} key={row.id}>
        <strong>Revision {row.revisionNumber}</strong><span>{row.status} · {displayDate(row.revisionDate || row.uploadedAt)}</span>
        <div className="mobile-action-row">
          {(/pdf/i.test(row.fileType || row.mimeType || row.filePath || row.fileName || "")) && <button className={btn} disabled={busy} onClick={() => void file(row, true)}><FileText size={16} /> Preview PDF</button>}
          <button className={btn} disabled={busy} onClick={() => void file(row)}><Download size={16} /> Download</button>
        </div>
      </article>)}</Load>
    </>}
  </div>;
}

function Issues({ project }: { project: number }) {
  const [revision, reload] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [mode, setMode] = useState<"create" | "respond" | "close" | "coordinator" | null>(null);
  const [term, setTerm] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const path = `/planning/${project}/issue-tracker`;
  const data = useData(`${path}/issues`, revision);
  const detail = useData(selected ? `${path}/issues/${selected}` : null, revision);
  const tags = useData(mode === "create" ? `${path}/tags` : null);
  const attachments = useData(selected ? `${path}/issues/${selected}/attachments` : null);
  const issue = detail.data as IssueTrackerIssue | undefined;
  return <div className="mobile-stack">
    {notice && <p role="status">{notice}</p>}
    {!selected && !mode && <>
      <div className="mobile-action-row"><button type="button" className="mobile-button" onClick={() => setMode("create")}>Raise issue</button></div>
      <SearchBox value={term} set={setTerm} />
      <Load data={data}>{rows(data.data).filter((row) => matches([row.title, row.issueNumber, row.status, row.currentDepartmentName], term)).map((row) =>
        <button className={fieldRow} key={row.id} onClick={() => { setSelected(row.id); setNotice(""); }}><span className="mobile-field-row-label"><strong>{row.title}</strong><small>{row.issueNumber} · {row.currentDepartmentName}</small></span><span className="mobile-chip">{row.status}</span></button>)}</Load>
    </>}
    {selected && <><button className={btn} onClick={() => { setSelected(null); setMode(null); setNotice(""); }}>Back to issues</button>
      <Load data={detail}>{issue && <section className={card}>
        <h3>{issue.title}</h3><span className="mobile-chip">{issue.status} · {issue.priority}</span><p>{issue.description}</p>
        <small>Raised {displayDate(issue.raisedDate)} · Required {displayDate(issue.requiredDate)}</small>
        {issue.steps?.map((step) => <details className="mobile-quality-entry" key={step.id}><summary>{step.departmentName} · {step.status}</summary><p>{step.responseText}</p><small>{displayDate(step.committedCompletionDate)}</small></details>)}
        {rows(attachments.data).map((row) => <button key={row.id} className={btn} disabled={busy} onClick={async () => {
          setBusy(true); try {
            const url = new URL(row.fileUrl, window.location.origin);
            if (url.origin !== window.location.origin || !url.pathname.startsWith("/uploads/")) throw Error("Invalid attachment");
            const response = await fetch(url); if (!response.ok) throw Error("Unable to download");
            downloadBlob(await response.blob(), sanitizeFileName(row.originalName || "Attachment"));
          } catch { setNotice("Could not download the attachment."); } finally { setBusy(false); }
        }}>{row.originalName || "Download attachment"}</button>)}
        {!mode && <div className="mobile-action-row">
          {issue.canRespond && <button className={btn} onClick={() => setMode("respond")}>Respond</button>}
          {issue.canCoordinatorClose && <button className={btn} onClick={() => setMode("coordinator")}>Close department step</button>}
          {issue.canClose && <button className={btn} onClick={() => setMode("close")}>Close issue</button>}
        </div>}
      </section>}</Load>
    </>}
    {mode && <form className={card} onSubmit={async (event) => {
      event.preventDefault(); if (busy) return;
      const form = new FormData(event.currentTarget);
      const value = (key: string) => String(form.get(key) || "").trim();
      setBusy(true); setNotice("");
      try {
        if (mode === "create") {
          const created = await issueTrackerService.createIssue(project, { title: value("title"), description: value("remarks"), tagIds: form.getAll("tag").map(Number), requiredDate: value("date") || undefined, priority: value("priority") as IssueTrackerIssue["priority"] });
          setSelected(created.id);
        } else if (selected && mode === "respond") await issueTrackerService.respondToIssue(project, selected, { responseText: value("remarks"), committedCompletionDate: value("date") || undefined });
        else if (selected && mode === "close") await issueTrackerService.closeIssue(project, selected, { closedRemarks: value("remarks") });
        else if (selected) await issueTrackerService.coordinatorCloseStep(project, selected, value("remarks"));
        setMode(null); reload((r) => r + 1); setNotice("Issue saved.");
      } catch (error) { setNotice(qualityError(error, "Could not save issue.")); }
      finally { setBusy(false); }
    }}>
      {mode === "create" && <><label className="mobile-stack">Title<input className="mobile-input" name="title" required maxLength={180} /></label>
        <label className="mobile-stack">Priority<select className="mobile-select" name="priority" defaultValue="MEDIUM">{["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((priority) => <option key={priority}>{priority}</option>)}</select></label>
        <fieldset><legend>Tags</legend>{rows(tags.data).filter((tag) => tag.isActive !== false).map((tag) => <label className="mobile-snag-check" key={tag.id}><input type="checkbox" name="tag" value={tag.id} />{tag.name}</label>)}</fieldset>{tags.error && <p role="alert">{tags.error}</p>}</>}
      <label className="mobile-stack">{mode === "create" ? "Description" : "Remarks"}<textarea className="mobile-textarea" name="remarks" required /></label>
      {(mode === "create" || mode === "respond") && <label className="mobile-stack">{mode === "create" ? "Required date" : "Committed date"}<input className="mobile-input" name="date" type="date" /></label>}
      <div className="mobile-action-row"><button className="mobile-button" disabled={busy}>Save</button><button type="button" className={btn} disabled={busy} onClick={() => setMode(null)}>Cancel</button></div>
    </form>}
  </div>;
}

function ProgressLogs({ project, approvals }: { project: number; approvals: boolean }) {
  const [revision, reload] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const data = useData(`/execution/${project}/${approvals ? "approvals/pending" : "logs"}?limit=${limit}&offset=${offset}&q=${encodeURIComponent(term)}`, revision);
  const action = async (reject: boolean) => {
    if (!selected.length || (reject && !reason.trim()) || busy) return;
    setBusy(true); setMessage("");
    try {
      await api.post(`/execution/${reject ? "reject" : "approve"}`, { logIds: selected, ...(reject ? { reason: reason.trim() } : {}) });
      setSelected([]); setReason(""); setOffset(0); reload((r) => r + 1); setMessage(reject ? "Progress rejected." : "Progress approved.");
    } catch (error) { setMessage(qualityError(error, "Could not update progress.")); }
    finally { setBusy(false); }
  };
  return <div className="mobile-stack"><SearchBox value={term} set={(value) => { setOffset(0); setSelected([]); setTerm(value); }} />
    {message && <p role="status">{message}</p>}
    {approvals && !!selected.length && <section className={card}>
      <strong>{selected.length} selected</strong><label className="mobile-stack">Rejection reason<input className="mobile-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="mobile-action-row"><button className="mobile-button" disabled={busy} onClick={() => void action(false)}>Approve selected</button><button className="mobile-button danger" disabled={busy || !reason.trim()} onClick={() => void action(true)}>Reject selected</button></div>
    </section>}
    <Load data={data}>{rows(data.data).map((row) =>
      <article className={card} key={row.id}>
        {approvals && <label className="mobile-snag-check"><input type="checkbox" disabled={busy} checked={selected.includes(Number(row.id))} onChange={(e) => setSelected((ids) => e.target.checked ? [...ids, Number(row.id)] : ids.filter((id) => id !== Number(row.id)))} /> Select entry</label>}
        <strong>{row.activity?.activityName || row.activityName || row.boqItem?.description || `Entry #${row.id}`}</strong>
        <span>{row.vendor?.name || row.vendorName} · {row.executedQty ?? row.quantity ?? row.qty ?? "—"}</span>
        <small>{displayDate(row.date || row.createdAt)} · {row.status || row.approvalStatus}</small>
      </article>)}</Load>
    {(offset > 0 || rows(data.data).length === limit) && <div className="mobile-action-row">
      <button className={btn} disabled={busy || !offset} onClick={() => { setSelected([]); setOffset(offset - limit); }}>Previous</button>
      <button className={btn} disabled={busy || rows(data.data).length < limit || (data.data.total != null && offset + limit >= data.data.total)} onClick={() => { setSelected([]); setOffset(offset + limit); }}>Next</button>
    </div>}
  </div>;
}

function ProgressEntry({ project }: { project: number }) {
  const { hasPermission, user } = useAuth();
  const tree = useData(`/eps/${project}/tree`);
  const [activity, setActivity] = useState("");
  const [location, setLocation] = useState("");
  const [catalog, setCatalog] = useState<{ key: string; nodes: Row[] | null }>();
  const [date, setDate] = useState(asOf);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const response = useData(activity && location ? `/execution/breakdown/${activity}/${location}` : null, revision);
  const breakdown = response.data as ExecutionBreakdown | undefined;
  const entries = (breakdown?.vendorBreakdown || []).flatMap((vendor) => vendor.boqBreakdown.flatMap((bucket) =>
    bucket.items.map((item) => ({ vendor, bucket, item })).filter(({ item, bucket: b }) => item.balanceQty > 0 && !!b.planId),
  )).filter(({ item }) => hasPermission(item.microActivityId ? "EXECUTION.MICRO.CREATE" : "EXECUTION.ENTRY.CREATE"));
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const nodeRows = (list: Row[]): Row[] => list.flatMap((node) => [node, ...nodeRows(rows(node.children))]);
  const locations = [...new Map(nodeRows(rows(tree.data)).filter((node) => !["COMPANY", "PROJECT"].includes(String(node.type))).map((node) => [node.id, node])).values()];
  const selectedNode = locations.find(node => String(node.id) === location);
  const leaf = Boolean(selectedNode && Array.isArray(selectedNode.children) && !selectedNode.children.length);
  const key = `${user?.id}:${project}:${revision}`;
  const bulk = catalog?.key === key ? catalog.nodes : undefined;
  const loadBulk = leaf && bulk === undefined;
  useEffect(() => {
    if (!loadBulk) return;
    const controller = new AbortController();
    api.get(`/planning/${project}/execution-ready/by-node`, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setCatalog({ key, nodes: data?.projectId === project && Array.isArray(data.nodes) ? data.nodes : null });
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ key, nodes: null });
      });
    return () => controller.abort();
  }, [key, loadBulk, project]);
  const single = useData(location && (!leaf || bulk === null) ? `/planning/${project}/execution-ready?wbsNodeId=${location}` : null, revision);
  const activities = leaf && bulk ? {
    data: bulk.find(node => String(node.epsNodeId) === location)?.activities ?? [],
    error: undefined,
  } : single;
  const masterPlans = rows(rows(activities.data).find((row) => String(row.id) === activity)?.plans);
  const masterMode = !!(response.data || response.error) && !breakdown?.vendorBreakdown?.length && masterPlans.length > 0 && hasPermission("EXECUTION.ENTRY.CREATE");
  return <form className="mobile-stack" onSubmit={async (event) => {
    event.preventDefault(); if (busy || !activity || !location) return;
    const wanted = masterMode ? masterPlans.flatMap((plan) => {
      const quantity = Number(quantities[`plan-${plan.planId}`]);
      return quantity > 0 ? [{ planId: Number(plan.planId), boqItemId: plan.boqItemId, microActivityId: null, quantity }] : [];
    }) : entries.flatMap(({ vendor, bucket, item }, index) => {
      const quantity = Number(quantities[index]);
      return quantity > 0 ? [{ planId: bucket.planId, workOrderItemId: bucket.workOrderItemId, boqItemId: bucket.boqItem?.id, boqSubItemId: item.boqSubItemId ?? bucket.boqSubItemId, vendorId: vendor.vendorId, microActivityId: item.microActivityId ?? null, quantity }] : [];
    });
    if (!wanted.length) return;
    if (wanted.some((entry) => entry.microActivityId) && wanted.some((entry) => !entry.microActivityId)) {
      setMessage("Submit master and micro quantities separately."); return;
    }
    const notes = String(new FormData(event.currentTarget).get("notes") || "").trim();
    setBusy(true); setMessage("");
    try {
      if (wanted[0].microActivityId) await api.post("/execution/progress/micro", { projectId: project, activityId: Number(activity), epsNodeId: Number(location), date, remarks: notes, entries: wanted });
      else {
        if (!hasPermission("EXECUTION.ENTRY.CREATE")) return;
        await api.post(`/execution/${project}/measurements`, { entries: wanted.map(({ quantity, ...entry }) => ({ ...entry, executedQty: quantity, activityId: Number(activity), wbsNodeId: Number(location), date, notes })) });
      }
      setQuantities({}); refresh((n) => n + 1); setMessage("Progress submitted.");
    } catch (error) { setMessage(qualityError(error, "Could not submit progress.")); }
    finally { setBusy(false); }
  }}>
    <Select label="Location" value={location} set={(v) => { setLocation(v); setActivity(""); setQuantities({}); }} blank="Select location" options={locations.map((row) => [String(row.id), row.label || row.name || row.data?.name])} />
    <Select label="Activity" value={activity} set={(v) => { setActivity(v); setQuantities({}); }} blank={location && !activities.data && !activities.error ? "Loading activities..." : "Select activity"} options={rows(activities.data).map((row) => [String(row.id), `${row.activityCode || ""} ${row.activityName || row.name}`.trim()])} />
    {(tree.error || activities.error) && <p role="alert">{tree.error || activities.error}</p>}
    {activity && location && <Load data={masterMode ? activities : response} empty="No linked work-order quantities available.">{masterMode ? masterPlans.map((plan) => {
      const balance = Number(plan.plannedQuantity || 0) - Number(plan.consumedQty || 0);
      const key = `plan-${plan.planId}`;
      return balance > 0 ? <label className={card} key={key}><strong>{plan.description || `Plan #${plan.planId}`}</strong><small>Balance {balance} {plan.uom}</small>
        <input aria-label={`Quantity for ${plan.description || plan.planId}`} className="mobile-input" type="number" min="0" max={balance} step="any" value={quantities[key] ?? ""} onChange={(e) => setQuantities({ ...quantities, [key]: e.target.value })} />
      </label> : null;
    }) : entries.map(({ vendor, bucket, item }, index) => <label className={card} key={`${bucket.planId}-${item.id}-${index}`}>
      <strong>{item.displayLabel || item.name || bucket.workOrderItemDescription}</strong><small>{vendor.vendorName} · Balance {item.balanceQty}</small>
      <input className="mobile-input" type="number" min="0" max={item.balanceQty} step="any" aria-label={`Quantity for ${item.name}`} value={quantities[index] ?? ""} onChange={(e) => setQuantities({ ...quantities, [index]: e.target.value })} />
    </label>)}</Load>}
    {(masterMode ? masterPlans.some((plan) => Number(plan.plannedQuantity || 0) > Number(plan.consumedQty || 0)) : !!entries.length) && <><label className="mobile-stack">Work date<input className="mobile-input" type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label><label className="mobile-stack">Remarks<textarea className="mobile-textarea" name="notes" /></label>
      <button className="mobile-button" disabled={busy || !Object.values(quantities).some((v) => Number(v) > 0)}>Submit progress</button></>}
    {message && <p role="status">{message}</p>}
    {hasPermission("EXECUTION.ENTRY.READ") && <Link className={btn} to={`/m/projects/${project}/progress/history`}>Progress history</Link>}
  </form>;
}

function Towers({ project }: { project: number }) {
  const data = useData(`/planning/${project}/tower-progress`);
  return <div className="mobile-stack"><Load data={data}>{rows(data.data?.towers).map((tower) => <section key={tower.epsNodeId} className={card}>
    <h3>{tower.towerName}</h3>
    {rows(tower.floors).map((floor) => <details key={floor.epsNodeId} className="mobile-quality-entry">
      <summary>{floor.floorName} · {Number(floor.progressPct || 0).toFixed(1)}%</summary>
      <progress aria-label={`${floor.floorName} progress`} value={Number(floor.progressPct || 0)} max={100} />
      {rows(floor.activities).map((activity) => <p key={activity.activityId || activity.id}>{activity.activityName || activity.name} · {Number(activity.progressPct ?? activity.percentComplete ?? 0).toFixed(1)}%</p>)}
    </details>)}
  </section>)}</Load></div>;
}

function Labor({ project }: { project: number }) {
  const { user, hasPermission } = useAuth();
  const [date, setDate] = useState(asOf);
  const [revision, reload] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState<Record<number, { count?: string; contractorName?: string }>>({});
  const types = useData(hasPermission("LABOR.CATEGORY.READ") ? `/labor/categories?projectId=${project}` : null);
  const entries = useData(`/labor/presence/${project}?date=${date}`, revision);
  const saved = rows(entries.data);
  const options = new Map<number, string>(rows(types.data).filter((row) => row.isActive !== false).map((row) => [Number(row.id), row.name]));
  saved.forEach((row) => { if (!options.has(row.categoryId)) options.set(row.categoryId, row.category?.name || `Trade #${row.categoryId}`); });
  const editable = hasPermission("LABOR.ENTRY.CREATE");
  return <form className="mobile-stack" onSubmit={async (event) => {
    event.preventDefault(); if (!editable || !user?.id || busy) return;
    const payload = Object.entries(edits).map(([key, edit]) => {
      const categoryId = Number(key);
      const prior = saved.find((row) => row.categoryId === categoryId);
      return { id: prior?.id, categoryId, date, count: Number(edit.count ?? prior?.count ?? 0), contractorName: edit.contractorName ?? prior?.contractorName ?? "" };
    });
    if (!payload.length) return;
    setBusy(true); setMessage("");
    try {
      await api.post(`/labor/presence/${project}`, { userId: user.id, entries: payload });
      setEdits({}); reload((r) => r + 1); setMessage("Labour presence saved.");
    } catch (error) { setMessage(qualityError(error, "Could not save labour presence.")); }
    finally { setBusy(false); }
  }}>
    <label className="mobile-stack">Attendance date<input type="date" className="mobile-input" required disabled={busy} value={date} onChange={(e) => { if (e.target.value) { setDate(e.target.value); setEdits({}); setMessage(""); } }} /></label>
    {message && <p role="status">{message}</p>}
    {types.error && <p role="alert">{types.error}</p>}
    <Load data={entries}>{[...options].map(([id, title]) => {
      const prior = saved.find((row) => row.categoryId === id);
      const patch = (change: { count?: string; contractorName?: string }) => setEdits((current) => ({ ...current, [id]: { ...current[id], ...change } }));
      return <section className={card} key={id}><strong>{title}</strong><label className="mobile-stack">Headcount
        <input className="mobile-input" type="number" min="0" step="1" disabled={busy || !editable} value={edits[id]?.count ?? prior?.count ?? 0} onChange={(e) => patch({ count: e.target.value })} /></label>
        <label className="mobile-stack">Contractor<input className="mobile-input" disabled={busy || !editable} value={edits[id]?.contractorName ?? prior?.contractorName ?? ""} onChange={(e) => patch({ contractorName: e.target.value })} /></label>
      </section>;
    })}</Load>
    {editable && <button className="mobile-button" disabled={busy || !Object.keys(edits).length}>Save attendance</button>}
  </form>;
}

const ehsRegisters: [string, string, string, string[], string[]][] = [
  ["performance", "Performance", "EHS.PERFORMANCE.MANAGE", ["month"], ["ehsRating", "housekeepingRating"]],
  ["manhours", "Manhours", "EHS.MANHOUR.READ", ["month"], ["totalWorkers", "workingDays", "totalManhours", "safeManhours"]],
  ["inspections", "Inspections", "EHS.INSPECTION.READ", ["inspectionName"], ["dueDate", "completedDate", "status", "remarks"]],
  ["trainings", "Training", "EHS.TRAINING.READ", ["topic"], ["date", "trainingType", "trainer", "attendeeCount", "status"]],
  ["legal", "Legal Register", "EHS.LEGAL.READ", ["requirement"], ["documentNumber", "responsibility", "certifiedDate", "expiryDate", "complianceStatus"]],
  ["machinery", "Machinery", "EHS.MACHINERY.MANAGE", ["equipmentName", "idNumber"], ["location", "certifiedDate", "expiryDate", "complianceStatus", "isActive"]],
  ["vehicles", "Vehicle Register", "EHS.VEHICLE.MANAGE", ["vehicleNumber"], ["vehicleType", "fitnessCertDate", "insuranceDate", "pollutionDate", "isActive"]],
  ["competencies", "Competency", "EHS.COMPETENCY.MANAGE", ["name"], ["role", "vehicleMachine", "licenseExpiry", "fitnessExpiry", "isActive"]],
];

type RegisterField = [name: string, label: string, kind?: "date" | "month" | "int" | "decimal" | "optional" | "expiry"];
const certDates: RegisterField[] = [["certifiedDate", "Certified date", "expiry"], ["expiryDate", "Expiry date", "expiry"]];
const registerForms: Record<string, { permission: string; document?: string; fields: RegisterField[] }> = {
  manhours: { permission: "EHS.MANHOUR.CREATE", fields: [["month", "Month", "month"], ["totalWorkers", "Workers", "int"], ["workingDays", "Working days", "int"], ["totalManhours", "Total manhours", "decimal"], ["safeManhours", "Safe manhours", "decimal"]] },
  trainings: { permission: "EHS.TRAINING.CREATE", fields: [["trainingType", "Training type"], ["topic", "Topic"], ["trainer", "Trainer"], ["date", "Training date", "date"], ["attendeeCount", "Attendees", "int"], ["duration", "Duration in minutes", "int"]] },
  legal: { permission: "EHS.LEGAL.MANAGE", document: "legal", fields: [["requirement", "Requirement"], ["responsibility", "Responsibility"], ["documentNumber", "Document number", "optional"], ...certDates] },
  machinery: { permission: "EHS.MACHINERY.MANAGE", document: "machinery", fields: [["equipmentName", "Equipment name"], ["idNumber", "ID number"], ["location", "Location"], ...certDates] },
  vehicles: { permission: "EHS.VEHICLE.MANAGE", document: "vehicle", fields: [["vehicleNumber", "Vehicle number"], ["vehicleType", "Vehicle type"], ["fitnessCertDate", "Fitness expiry", "expiry"], ["insuranceDate", "Insurance expiry", "expiry"], ["pollutionDate", "Pollution expiry", "expiry"]] },
  competencies: { permission: "EHS.COMPETENCY.MANAGE", document: "competency", fields: [["name", "Name"], ["role", "Role"], ["vehicleMachine", "Assigned vehicle or machine"], ["licenseExpiry", "Licence expiry", "date"], ["fitnessExpiry", "Fitness expiry", "expiry"]] },
};

function RegisterForm({ project, register, close, saved }: { project: number; register: string; close: () => void; saved: () => void }) {
  const [na, setNa] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const config = registerForms[register];
  return <form className={card} onSubmit={async (event) => {
    event.preventDefault(); if (busy) return;
    const form = new FormData(event.currentTarget);
    const payload: Record<string, unknown> = {};
    for (const [name, label, kind] of config.fields) {
      const value = String(form.get(name) ?? "").trim();
      if (!value && !["expiry", "optional"].includes(kind || "")) { setMessage(`${label} is required.`); return; }
      if (kind === "expiry") {
        payload[name] = na[name] ? null : value || null;
        payload[name + "NotApplicable"] = !!na[name];
      } else if (value) {
        payload[name] = kind === "month" ? `${value}-01` : ["decimal", "int"].includes(kind || "") ? Number(value) : value;
      }
    }
    if (register === "manhours") payload.totalManpower = payload.totalWorkers;
    setBusy(true); setMessage("");
    try {
      const file = form.get("document");
      if (config.document && file instanceof File && file.size > 0) {
        const upload = new FormData();
        upload.append("recordType", config.document);
        upload.append("file", file);
        Object.assign(payload, (await api.post(`/ehs/${project}/documents`, upload)).data);
      }
      await api.post(`/ehs/${project}/${register}`, payload);
      saved();
    } catch (error) { setMessage(qualityError(error, "Could not save the register entry.")); }
    finally { setBusy(false); }
  }}>
    <h3 className="mobile-section-title">New register entry</h3>
    {config.fields.map(([name, label, kind]) => <div className="mobile-stack" key={name}>
      <label className="mobile-stack">{label}{name === "trainingType" ?
        <select className="mobile-select" name={name} required>{["INDUCTION", "TBT", "SPECIALIZED", "FIRE_DRILL", "FIRST_AID"].map((type) => <option key={type} value={type}>{type.replace(/_/g, " ")}</option>)}</select> :
        <input className="mobile-input" name={name} required={kind !== "optional" && kind !== "expiry"} disabled={!!na[name]}
          type={kind === "date" || kind === "expiry" ? "date" : kind === "month" ? "month" : kind === "int" || kind === "decimal" ? "number" : "text"}
          min={["int", "decimal"].includes(kind || "") ? 0 : undefined} step={kind === "decimal" ? "0.01" : undefined} />}</label>
      {kind === "expiry" && <label className="mobile-snag-check"><input type="checkbox" checked={!!na[name]} onChange={(event) => setNa({ ...na, [name]: event.target.checked })} /> {label} not applicable</label>}
    </div>)}
    {config.document && <label className="mobile-stack">Supporting document (optional)<input className="mobile-input" type="file" name="document" accept="application/pdf,image/*" /></label>}
    {message && <p role="alert">{message}</p>}
    <div className="mobile-action-row"><button className="mobile-button" disabled={busy}>Save entry</button><button type="button" className={btn} disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}

function EhsRegisters({ project }: { project: number }) {
  const { hasPermission } = useAuth();
  const [selection, setSelection] = useState("");
  const [term, setTerm] = useState("");
  const [adding, setAdding] = useState(false);
  const [revision, reload] = useState(0);
  const [message, setMessage] = useState("");
  const options = ehsRegisters.filter((row) => hasPermission(row[2]));
  const current = options.find(([id]) => id === selection) || options[0];
  const data = useData(current ? `/ehs/${project}/${current[0]}` : null, revision);
  const value = (record: Row, key: string) => record[key + "NotApplicable"] ? "Not Applicable" :
    key === "isActive" ? (record[key] === false ? "Inactive" : "Active") :
      /date|expiry|month/i.test(key) ? displayDate(record[key]) : String(record[key] ?? "—");
  if (!current) return <p className={card}>No compliance register access.</p>;
  const mutation = registerForms[current[0]];
  return <div className="mobile-stack">
    <Select label="Register" value={current[0]} set={(v) => { setSelection(v); setTerm(""); setAdding(false); setMessage(""); }} options={options.map(([id, title]) => [id, title])} />
    {message && <p role="status">{message}</p>}
    {mutation && hasPermission(mutation.permission) && (adding ?
      <RegisterForm key={current[0]} project={project} register={current[0]} close={() => setAdding(false)} saved={() => { setAdding(false); reload((r) => r + 1); setMessage("Register entry saved."); }} /> :
      <button type="button" className="mobile-button" onClick={() => { setAdding(true); setMessage(""); }}>Add entry</button>)}
    <SearchBox value={term} set={setTerm} />
    <Load data={data}>{rows(data.data).filter((record) => matches([...current[3], ...current[4]].map((key) => value(record, key)), term)).map((record) => <article className={card} key={record.id}>
      <strong>{current[3].map((key) => value(record, key)).filter((part) => part && part !== "—" && part !== "-").join(" · ") || "Untitled record"}</strong>
      <dl className="mobile-field-facts">{current[4].map((key) => <div key={key}><dt>{key.replace(/([A-Z])/g, " $1").replace(/^./, (first) => first.toUpperCase())}</dt><dd>{value(record, key)}</dd></div>)}</dl>
      {typeof record.documentUrl === "string" && /^\/?uploads\//.test(record.documentUrl) && <a className={btn} target="_blank" rel="noreferrer" href={getPublicFileUrl(record.documentUrl)}>View document</a>}
    </article>)}</Load>
  </div>;
}

export default function MobileFieldWorkspace({ page, project }: { page: FieldPage; project: number }) {
  switch (page) {
    case "schedule": return <Schedule project={project} />;
    case "work-orders": return <WorkOrders project={project} />;
    case "micro": return <MicroSchedules project={project} />;
    case "design": return <Drawings project={project} />;
    case "issues": return <Issues project={project} />;
    case "progress-entry": return <ProgressEntry project={project} />;
    case "progress-approvals": return <ProgressLogs project={project} approvals />;
    case "progress-history": return <ProgressLogs project={project} approvals={false} />;
    case "tower": return <Towers project={project} />;
    case "labor": return <Labor project={project} />;
    case "ehs-registers": return <EhsRegisters project={project} />;
  }
}
