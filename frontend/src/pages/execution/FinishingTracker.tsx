import { useDeferredValue, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams, useBlocker } from "react-router-dom";
import { BarChart3, ChevronRight, Download, History as HistoryIcon, Plus, RefreshCw, Search, Settings, X, Save, Trash2, Maximize2, Minimize2, GripVertical, Columns3 } from "lucide-react";
import api from "../../api/axios";
import { useAuth } from "../../context/AuthContext";
import { displayDate, displayDateTime } from "../../utils/display-date";
import { applies, key, scopes, statusNames, summarize, hierarchyRows, locationKey, entryLabel, naturalFloors, type Activity, type Board, type Location, type Progress, type Status, type Scope, type History, type TargetSchedule } from "./finishing-model";
import FinishingDashboard from "./FinishingDashboard";
import FinishingSchedule from "./FinishingSchedule";
import FinishingPlanningLinks from "./FinishingPlanningLinks";
import "./finishing.css";
import FinishingProgressSheet, { type SheetDraft } from "./FinishingProgressSheet";

const errorText = (error: unknown) => {
  const message = (error as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
  return Array.isArray(message) ? message.join(" ") : message || "Unable to complete the request. Please retry.";
};
const blank = (scope: Scope = "UNIT"): Activity => ({ id: 0, name: "", description: "", scope, entryMode: "PERCENTAGE", roomTypes: [], weight: 1, sequence: 0, predecessorId: null, vendorId: null, engineerId: null, scheduleActivityId: null, plannedStart: null, plannedFinish: null, verificationRequired: false, active: true });
const presets = [
  ["Corridor flooring", "FLOOR"], ["Lift lobby painting", "FLOOR"], ["Main door fixing", "UNIT"], ["Electrical DB installation", "UNIT"], ["Wall painting", "ROOM"], ["Floor tiling", "ROOM"], ["False ceiling", "ROOM"], ["Plumbing fixtures", "ROOM"],
] as const;

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  useEffect(() => { const handler = (e: KeyboardEvent) => { if (e.key === "Escape") close(); }; window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler); }, [close]);
  return <div className="ft-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
    <section className="ft-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2><button type="button" className="ft-icon" title="Close" aria-label="Close" onClick={close}><X size={19}/></button></header>
      {children}
    </section>
  </div>;
}

function ActivityEditor({ board, initial, close, saved }: { board: Board; initial: Activity; close: () => void; saved: () => void }) {
  const [draft, setDraft] = useState<Activity>(()=>({...initial,roomNames:initial.roomNames??(initial.id&&initial.scope==="ROOM"&&initial.roomTypes.length?[...new Set(board.locations.filter(l=>applies(initial,l)).map(l=>l.name))]:[])}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const patch = (p: Partial<Activity>) => setDraft((d) => ({ ...d, ...p }));
  const roomNames = [...new Map(board.locations.filter(l=>l.scope==="ROOM").map(l=>[l.name.trim().toLowerCase(),l.name.trim()])).values()].sort();
  const isChecked=(name:string)=>!!draft.roomNames?.some(n=>n.toLowerCase()===name.toLowerCase());
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (busy) return;
    if(draft.scope==="ROOM"&&!draft.roomNames?.length){setError("Select at least one applicable room.");return;}
    setBusy(true); setError("");
    const { id, name, description, scope, roomTypes, weight, sequence, predecessorId, vendorId, engineerId, scheduleActivityId, plannedStart, plannedFinish, verificationRequired, active } = draft;
    const payload = { name, description, category:draft.category||"", scope, entryMode: draft.entryMode || "PERCENTAGE", roomTypes: scope==="ROOM"?[]:roomTypes, roomNames:scope==="ROOM"?draft.roomNames:null, weight, sequence, predecessorId, vendorId, engineerId, scheduleActivityId, plannedStart, plannedFinish, verificationRequired, active };
    try {
      const url = `/finishing/${board.project.id}/activities`;
      if (id) await api.put(url + "/" + id, payload); else await api.post(url, payload);
      saved();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return <Modal title={initial.id ? "Edit activity" : "New finishing activity"} close={() => { if (!busy) close(); }}>
    <form onSubmit={save} className="ft-form">
      {!initial.id && <label>Start from template<select defaultValue="" onChange={(e) => { const p = presets[Number(e.target.value)]; if (e.target.value !== "" && p) patch({ name: p[0], scope: p[1] }); }}><option value="">Custom activity</option>{presets.map(([name], i) => <option value={i} key={name}>{name}</option>)}</select></label>}
      <label>Activity name<input autoFocus value={draft.name} required maxLength={160} onChange={(e) => patch({ name: e.target.value })}/></label>
      <label>Category<input value={draft.category||""} maxLength={100} list="ft-category-options" onChange={e=>patch({category:e.target.value})}/><datalist id="ft-category-options">{[...new Set(board.activities.map(a=>a.category).filter(Boolean))].map(c=><option key={c} value={c}/>)}</datalist></label>
      <label>Description<textarea value={draft.description} onChange={(e) => patch({ description: e.target.value })} rows={2}/></label>
      <div className="ft-form-grid">
        <label>Tracking level<select value={draft.scope} onChange={(e) => patch({ scope: e.target.value as Scope, roomTypes: [],roomNames:[] })}>{scopes.map((s) => <option key={s}>{s}</option>)}</select></label>
        <label>Progress entry mode<select aria-label="Progress entry mode" value={draft.entryMode || "PERCENTAGE"} onChange={e=>patch({entryMode:e.target.value as Activity["entryMode"]})}><option value="PERCENTAGE">Percentage (0-100%)</option><option value="STATUS">Not started / WIP / Completed</option></select></label>
        <label>Weightage<input type="number" min={1} max={10000} required value={draft.weight} onChange={(e) => patch({ weight: Number(e.target.value) })}/></label>
        <label>Display order<input type="number" min={0} step={1} value={draft.sequence} onChange={(e) => patch({ sequence: Number(e.target.value) })}/></label>
      </div>
      {draft.entryMode === "STATUS" && <p className="ft-sheet-notice">Not started = 0%, WIP = 50%, Completed = 100%. Existing saved percentages are retained until updated.</p>}
      {draft.scope === "ROOM" && <fieldset><legend>Which rooms require this activity?</legend><div className="ft-actions"><span>{draft.roomNames?.length||0} selected</span><button type="button" onClick={()=>patch({roomNames})}>Select all</button><button type="button" onClick={()=>patch({roomNames:[]})}>Clear</button></div><div className="ft-room-options">{roomNames.map(r=><label key={r}><input type="checkbox" checked={isChecked(r)} onChange={e=>patch({roomNames:e.target.checked?[...(draft.roomNames||[]),r]:(draft.roomNames||[]).filter(n=>n.toLowerCase()!==r.toLowerCase())})}/>{r}</label>)}</div>{!roomNames.length&&<p>No rooms configured in Quality Floor and Unit Structure.</p>}</fieldset>}
      <div className="ft-form-grid">
        <label>Planned start<input type="date" value={draft.plannedStart || ""} onChange={(e) => patch({ plannedStart: e.target.value || null })}/></label>
        <label>Planned finish<input type="date" min={draft.plannedStart || undefined} value={draft.plannedFinish || ""} onChange={(e) => patch({ plannedFinish: e.target.value || null })}/></label>
        <label>Vendor<select value={draft.vendorId || ""} onChange={(e) => patch({ vendorId: Number(e.target.value) || null })}><option value="">Unassigned</option>{board.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
        <label>Engineer<select value={draft.engineerId || ""} onChange={(e) => patch({ engineerId: Number(e.target.value) || null })}><option value="">Unassigned</option>{board.engineers.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
      </div>
      <label>Predecessor<select value={draft.predecessorId || ""} onChange={(e) => patch({ predecessorId: Number(e.target.value) || null })}><option value="">None</option>{board.activities.filter((a) => a.active && a.id !== draft.id).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.scope})</option>)}</select></label>
      <label>Linked schedule activity (optional)<select value={draft.scheduleActivityId || ""} onChange={(e) => patch({ scheduleActivityId: Number(e.target.value) || null })}><option value="">Independent</option>{board.schedule.map((a) => <option value={a.id} key={a.id}>{a.activityCode} - {a.activityName}</option>)}</select></label>
      <label className="ft-checkbox"><input type="checkbox" checked={draft.verificationRequired} onChange={(e) => patch({ verificationRequired: e.target.checked })}/> Require verification after completion</label>
      <label className="ft-checkbox"><input type="checkbox" checked={draft.active} onChange={(e) => patch({ active: e.target.checked })}/> Active</label>
      {error && <p role="alert" className="ft-error">{error}</p>}
      <footer><button type="button" onClick={close} disabled={busy}>Cancel</button><button className="ft-primary" disabled={busy}>{busy ? "Saving..." : "Save activity"}</button></footer>
    </form>
  </Modal>;
}

function ProgressEditor({ project, activity, location, prior, pending, close, saved }: { project: number; activity: Activity; location: Location; prior?: Progress; pending?: SheetDraft; close: () => void; saved: (p: Progress) => void }) {
  const { hasPermission } = useAuth();
  const canUpdate = hasPermission("EXECUTION.FINISHING.UPDATE");
  const canVerify = hasPermission("EXECUTION.FINISHING.VERIFY");
  const canManage = hasPermission("EXECUTION.FINISHING.MANAGE");
  const [status, setStatus] = useState<Status>(pending?.status || prior?.status || "NOT_STARTED");
  const [percent, setPercent] = useState(pending?.percent ?? prior?.percent ?? 0);
  const [remarks, setRemarks] = useState(pending?.remarks ?? prior?.remarks ?? "");
  const [history, setHistory] = useState<History[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const path = `/finishing/${project}/activities/${activity.id}/targets/${location.id}`;
  useEffect(() => { let live = true; api.get(path + "/history").then((r) => { if (live) setHistory(r.data); }).catch((e) => { if (live) setHistoryError(errorText(e)); }); return () => { live = false; }; }, [path]);
  const mutable = activity.active && canUpdate && !activity.planningLinks?.[String(location.id)] && (prior?.status !== "VERIFIED" || canVerify);
  const choices = (Object.keys(statusNames) as Status[]).filter((s) => s === status || (s === "VERIFIED" ? canVerify && prior?.status === "COMPLETED" : s === "NOT_APPLICABLE" ? mutable && canManage : mutable));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    if (pending && pending.revision !== (prior?.revision || 0)) {
      setError("The server value changed. Discard the stale sheet edit and reopen this entry.");setBusy(false);return;
    }
    try { const r = await api.put(path, { status, percent, remarks, revision: prior?.revision || 0 }); saved(r.data); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return <Modal title={activity.name} close={() => { if (!busy) close(); }}>
    <form className="ft-form" onSubmit={submit}>
      <p className="ft-path">{location.path}</p>{activity.description && <p>{activity.description}</p>}
      {pending && <p className="ft-sheet-notice">Unsaved sheet value: {pending.percent}% · Last saved: {prior?.percent || 0}%</p>}
      <div className="ft-form-grid"><label>Status<select aria-label="Status" value={status} disabled={!mutable && !canVerify} onChange={(e) => { const s = e.target.value as Status; setStatus(s); if (s === "COMPLETED" || s === "VERIFIED") setPercent(100); else if (s === "NOT_STARTED" || s === "NOT_APPLICABLE") setPercent(0); else if (s === "IN_PROGRESS") setPercent(activity.entryMode==="STATUS"?50:Math.max(1,Math.min(99,percent))); else setPercent(Math.min(99,percent)); }}>{choices.map((s) => <option value={s} key={s}>{entryLabel(activity,s)}</option>)}</select></label>
      <label>Completion (%)<input type="number" min={status === "IN_PROGRESS" ? 1 : 0} max={99} step={1} value={percent} disabled={!mutable || (activity.entryMode==="STATUS" && status==="IN_PROGRESS") || !["ON_HOLD","IN_PROGRESS"].includes(status)} onChange={(e) => setPercent(Number(e.target.value))}/></label></div>
      {["IN_PROGRESS","ON_HOLD"].includes(status) && !(activity.entryMode==="STATUS" && status==="IN_PROGRESS") && <input type="range" aria-label="Completion percentage" min={status === "IN_PROGRESS" ? 1 : 0} max={99} value={percent} disabled={!mutable} onChange={(e) => setPercent(Number(e.target.value))}/>}
      {activity.entryMode==="STATUS" && status==="IN_PROGRESS" && percent!==50 && <button type="button" disabled={!mutable} onClick={()=>setPercent(50)}>Set WIP to 50%</button>}
      <label>Remarks<textarea rows={3} value={remarks} disabled={!mutable && !canVerify} required={["ON_HOLD","NOT_APPLICABLE"].includes(status)} onChange={(e) => setRemarks(e.target.value)}/></label>
      {error && <p className="ft-error" role="alert">{error}</p>}
      <footer><button type="button" onClick={close} disabled={busy}>Close</button>{(mutable || (canVerify && status === "VERIFIED" && prior?.status === "COMPLETED")) && <button className="ft-primary" disabled={busy}>{busy ? "Saving..." : "Save progress"}</button>}</footer>
      <section className="ft-history"><h3><HistoryIcon size={16}/> Update history</h3>
        {historyError ? <p role="alert">{historyError}</p> : history === null ? <p>Loading history...</p> : !history.length ? <p>No updates yet.</p> : history.map((h) => <div key={h.id}><strong>{statusNames[h.status]} · {h.percent}%</strong><small>{h.actorName} · {displayDateTime(h.createdAt)}</small>{h.remarks && <p>{h.remarks}</p>}</div>)}
      </section>
    </form>
  </Modal>;
}

type ChartStats = ReturnType<typeof summarize>;
function FinishingCharts({summary,groups}: {summary:ChartStats;groups:{title:string;rows:{name:string;s:ChartStats}[]}[]}) {
  const [group,setGroup]=useState(0);
  const [sort,setSort]=useState("progress");
  const rows=groups[group].rows.filter(r=>r.s.count>0).sort((a,b)=>sort==="overdue"?b.s.overdue-a.s.overdue:sort==="remaining"?(b.s.count-b.s.done)-(a.s.count-a.s.done):a.s.percent-b.s.percent);
  const max=Math.max(1,...rows.map(r=>r.s.overdue));
  return <section className="ft-insights">
    <header><div><h2>Weighted completion</h2><strong>{summary.percent}%</strong></div>
      <div><h3>Closed</h3>{summary.done.toLocaleString()} / {summary.count.toLocaleString()}</div>
      <div><h3>Overdue</h3>{summary.overdue.toLocaleString()}</div>
      <div><h3>Awaiting verification</h3>{summary.pendingVerification.toLocaleString()}</div>
    </header>
    <div className="ft-actions">
      {groups.map((g,i)=><button key={g.title} aria-pressed={i===group} onClick={()=>setGroup(i)}>{g.title}</button>)}
      <select aria-label="Rank by" value={sort} onChange={e=>setSort(e.target.value)}>
        <option value="progress">Lowest progress first</option><option value="remaining">Most outstanding first</option><option value="overdue">Most overdue first</option>
      </select>
    </div>
    <div className="ft-comparison">
      <div className="ft-chart-heading"><span>{groups[group].title}</span><span>Weighted progress</span><span>Outstanding</span><span>Overdue</span></div>
      {rows.map(({name,s},i)=><div key={i}>
        <strong>{name}</strong>
        <div className="ft-chart-meter"><progress value={s.percent} max={100}/><b>{s.percent}%</b></div>
        <span>{(s.count-s.done).toLocaleString()}</span>
        <div className="ft-chart-meter ft-overdue"><progress value={s.overdue} max={max}/><b>{s.overdue.toLocaleString()}</b></div>
      </div>)}
      {!rows.length&&<p>No applicable work for these filters.</p>}
    </div>
  </section>;
}

export function FinishingWorkspace({ project, mobile = false }: { project: number; mobile?: boolean }) {
  const { hasPermission, user } = useAuth();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState<"progress" | "dashboard" | "schedule" | "analysis" | "configuration" | "links">("dashboard");
  const [focusMode,setFocusMode]=useState(false);
  const [quickStatus,setQuickStatus]=useState(true);
  useEffect(()=>{if(!focusMode)return;const handler=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!document.querySelector(".ft-dialog"))setFocusMode(false);};window.addEventListener("keydown",handler);return()=>window.removeEventListener("keydown",handler);},[focusMode]);
  const [filters, setFilters] = useState({tower:[],floor:[],vendor:[],category:[],scope:[],activity:[]} as Record<string,string[]>);
  const {tower,floor,vendor}=filters;
  const [reportMode,setReportMode]=useState("filtered");
  useEffect(()=>{
    const close=(event:Event)=>{
      document.querySelectorAll<HTMLDetailsElement>(".ft-tools[open], .ft-multi[open]").forEach(menu=>{
        if(!menu.contains(event.target as Node) || (event instanceof KeyboardEvent && event.key==="Escape")) menu.open=false;
      });
    };
    document.addEventListener("pointerdown",close);
    document.addEventListener("keydown",close);
    return ()=>{document.removeEventListener("pointerdown",close);document.removeEventListener("keydown",close);};
  },[]);
  const [charts,setCharts]=useState(false);
  const [views,setViews]=useState<{id:number;viewName:string;config:typeof filters}[]>([]);
  const [selectedView,setSelectedView]=useState("");
  const [deletingView,setDeletingView]=useState(false);
  const [viewError,setViewError]=useState("");
  const savedView=views.find(v=>String(v.id)===selectedView);
  async function deleteView(){
    if(!savedView || deletingView || !window.confirm(`Delete saved view "${savedView.viewName}"?`)) return;
    setDeletingView(true);
    setViewError("");
    try {
      await api.delete("/table-views/"+savedView.id);
      setViews(old=>old.filter(v=>v.id!==savedView.id));
      setSelectedView("");
    } catch {
      setViewError("Unable to delete this view. Please retry.");
    } finally {
      setDeletingView(false);
    }
  }
  const tableId="finishing-"+project;
  useEffect(()=>{let live=true;api.get("/table-views/"+tableId).then(({data})=>{if(live)setViews(data);}).catch(()=>{if(live)setSaveNotice("Could not load saved views.");});return()=>{live=false;};},[tableId,user?.id]);
  const changeFilters=(next:typeof filters)=>{setFilters(next);setPage(0);};
  const matches=(values:string[],value:unknown)=>!values.length||values.includes(String(value));
  const [hiddenColumns,setHiddenColumns]=useState<Set<number>>(()=>{try{return new Set(JSON.parse(localStorage.getItem(`setu-finishing-columns-${project}`)||"[]"));}catch{return new Set();}});
  useEffect(()=>{try{localStorage.setItem(`setu-finishing-columns-${project}`,JSON.stringify([...hiddenColumns]));}catch{/* Storage is optional. */}},[hiddenColumns,project]);
  const [columnMenu,setColumnMenu]=useState(false);

  const [treeLevel,setTreeLevel]=useState("unit");
  const [dragActivity,setDragActivity]=useState<number|null>(null);
  const [reportBusy,setReportBusy]=useState(false);
  const [scheduleDirty,setScheduleDirty]=useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [editor, setEditor] = useState<Activity | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Activity | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [selection, setSelection] = useState<{ a: Activity; l: Location } | null>(null);
  const [drafts, setDrafts] = useState<Record<string,SheetDraft>>({});
  const [undoStack, setUndoStack] = useState<Record<string,SheetDraft>[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState("");
  const canRead = hasPermission("EXECUTION.FINISHING.READ");
  useEffect(() => {
    if (!canRead) return;
    let active = true; setLoading(true); setError("");
    api.get<Board>(`/finishing/${project}?compact=1`).then((r) => { if (active) setBoard(r.data); }).catch((e) => { if (active) setError(errorText(e)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [project, refresh, canRead]);
  const [optionsFor,setOptionsFor]=useState<Board["locations"]>();
  const needsOptions=!!editor||view==="links"||view==="analysis"||view==="configuration";
  const optionsReady=board?.locations===optionsFor;
  useEffect(()=>{
    if(!needsOptions||!board||optionsReady||!board.fullAccess)return;
    let active=true;
    api.get<Pick<Board,"engineers"|"schedule">>(`/finishing/${project}/options`).then(({data})=>{
      if(active){setBoard(b=>b?{...b,...data}:b);setOptionsFor(board.locations);}
    }).catch(e=>{if(active)setError(errorText(e));});
    return ()=>{active=false;};
  },[needsOptions,board?.locations,optionsReady,project,board?.fullAccess]);
  const progress = useMemo(() => new Map((board?.progress || []).map((p) => [key(p.activityId,p.targetId),p])), [board?.progress]);
  const targetSchedule=useMemo(()=>new Map((board?.targetSchedule||[]).map(s=>[key(s.activityId,s.targetId),s])),[board?.targetSchedule]);
  const mergeSchedule=(records:TargetSchedule[])=>setBoard(b=>{
    if(!b)return b;
    const ids=new Set(records.map(r=>key(r.activityId,r.targetId)));
    return {...b,targetSchedule:[...(b.targetSchedule||[]).filter(r=>!ids.has(key(r.activityId,r.targetId))),...records]};
  });
  const draftCount = Object.keys(drafts).length;
  const blocker=useBlocker(({currentLocation,nextLocation})=>(!!draftCount||scheduleDirty)&&(currentLocation.pathname!==nextLocation.pathname||currentLocation.search!==nextLocation.search));
  useEffect(()=>{if(blocker.state==="blocked"){if(window.confirm("Leave this page without saving your changes?"))blocker.proceed();else blocker.reset();}},[blocker]);
  useEffect(() => {
    if (!draftCount&&!scheduleDirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload",warn);
    return () => window.removeEventListener("beforeunload",warn);
  },[draftCount,scheduleDirty]);
  const remember = (changes:Record<string,SheetDraft|null>) => {
    setUndoStack(old=>[...old.slice(-19),drafts]);
    setDrafts(old=>{ const next={...old}; for(const [id,d] of Object.entries(changes)) { if(d)next[id]=d;else delete next[id]; } return next; });
    setSaveNotice("");
  };
  const mergeSaved = (p:Progress) => setBoard(b=>b?{...b,progress:[...b.progress.filter(r=>key(r.activityId,r.targetId)!==key(p.activityId,p.targetId)),p]}:b);
  const saveSheet = async () => {
    if(saving||!draftCount)return;
    setSaving(true);setSaveNotice("");setUndoStack([]);
    const all=board?.activities||[];
    const depth=(id:number)=>{let n=0;const seen=new Set<number>();let a=all.find(a=>a.id===id);while(a?.predecessorId&&!seen.has(a.id)){seen.add(a.id);n++;a=all.find(x=>x.id===a?.predecessorId);}return n;};
    const entries=Object.entries(drafts).sort(([,a],[,b])=>depth(a.activityId)-depth(b.activityId));
    let saved=0,failed=0;
    for(let offset=0;offset<entries.length;offset+=100){
      const chunk=entries.slice(offset,offset+100);
      try {
        const {data}=await api.put<{saved:Progress[];errors:{activityId:number;targetId:number;error:string}[]}>(`/finishing/${project}/progress/batch`,{entries:chunk.map(([,d])=>({activityId:d.activityId,targetId:d.targetId,percent:d.percent,status:d.status,remarks:d.remarks,revision:d.revision}))});
        const ids=new Set(data.saved.map(r=>key(r.activityId,r.targetId)));
        setBoard(b=>b?{...b,progress:[...b.progress.filter(r=>!ids.has(key(r.activityId,r.targetId))),...data.saved]}:b);
        setDrafts(old=>{const next={...old};for(const id of ids)delete next[id];for(const err of data.errors){const id=key(err.activityId,err.targetId);next[id]={...next[id],error:err.error};}return next;});
        saved+=data.saved.length;failed+=data.errors.length;
      }catch(e){
        failed+=entries.length-offset;
        setDrafts(old=>{const next={...old};for(const [id,d] of entries.slice(offset))next[id]={...d,error:errorText(e)};return next;});
        break;
      }
      setSaveNotice(`${saved} saved · ${failed} failed · ${entries.length-saved-failed} remaining`);
    }
    setSaving(false);
    setSaveNotice(failed?`${saved} saved; ${failed} could not be saved. Failed edits remain in the sheet. Review the errors before retrying.`:`${saved} changes saved.`);
  };
  const canManage = !!board?.fullAccess && hasPermission("EXECUTION.FINISHING.MANAGE");
  const deleteActivity = async () => {
    if (!deleteTarget || !canManage || deleting || saving || draftCount) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const { data } = await api.delete<{deletedProgress: number; deletedHistory: number}>(`/finishing/${project}/activities/${deleteTarget.id}`);
      setBoard(b => b ? {...b, activities: b.activities.filter(a => a.id !== deleteTarget.id), progress: b.progress.filter(p => p.activityId !== deleteTarget.id)} : b);
      setUndoStack([]);
      setDeleteTarget(null);
      setSaveNotice(`Deleted ${deleteTarget.name}: ${data.deletedProgress} progress records and ${data.deletedHistory} history entries removed.`);
      reload();
    } catch (e) { setDeleteError(errorText(e)); }
    finally { setDeleting(false); }
  };
  const applied=useDeferredValue(filters);
  const appliedSearch=useDeferredValue(search);
  const activities=useMemo(()=> (board?.activities||[]).filter(a=>a.active&&matches(applied.activity,a.id)&&matches(applied.vendor,a.vendorId)&&matches(applied.category,a.category||"Uncategorized")&&matches(applied.scope,a.scope)),[board?.activities,applied]);
  const locations=useMemo(()=> (board?.locations||[]).filter(l=>matches(applied.tower,l.tower)&&matches(applied.floor,l.floorId)),[board?.locations,applied.tower,applied.floor]);
  const visibleActivities=useMemo(()=>activities.filter(a=>!hiddenColumns.has(a.id)),[activities,hiddenColumns]);
  const columns=useMemo(()=>focusMode&&view==="progress"&&quickStatus?visibleActivities.map(a=>({...a,entryMode:"STATUS" as const})):visibleActivities,[visibleActivities,focusMode,view,quickStatus]);
  const {rows,pages}=useMemo(()=>{
    if(view!=="progress")return {rows:[],pages:[]};
    const searchText=appliedSearch.toLowerCase();
  const matching = locations.filter(l=>l.path.toLowerCase().includes(searchText)&&columns.some(a=>applies(a,l)));
  const matchingKeys = new Set(matching.map(locationKey));
  const matchingFloors = new Set(matching.map(l=>l.floorId));
  const matchingUnits = new Set(matching.filter(l=>l.unitId!=null).map(l=>l.unitId));
  const rows = locations.filter(l=>l.scope==="FLOOR"?matchingFloors.has(l.id):l.scope==="UNIT"?matchingUnits.has(l.id):matchingKeys.has(locationKey(l)));
  const pages=[...new Set(naturalFloors(rows).map(l=>l.tower))];
    return {rows,pages};
  },[locations,columns,appliedSearch,view]);
  const currentPage=Math.min(page,Math.max(0,pages.length-1));
  const pageLocations=useMemo(()=>rows.filter(l=>l.tower===pages[currentPage]),[rows,pages,currentPage]);
  const roomLocations=useMemo(()=>pageLocations.filter(l=>l.scope==="ROOM"),[pageLocations]);
  const sheetRows=useMemo(()=>hierarchyRows(pageLocations).filter(l=>treeLevel==="floor"?l.scope==="FLOOR":treeLevel==="room"?columns.some(a=>applies(a,l))||l.scope!=="ROOM":l.scope!=="ROOM"&&(l.scope==="UNIT"||columns.some(a=>applies(a,l)))),[pageLocations,treeLevel,columns]);
  const descendants = (l: Location) => locations.filter((t) => t.floorId === l.floorId && (l.scope === "FLOOR" || (l.scope === "UNIT" && t.unitId === l.unitId) || (l.scope === "ROOM" && t.scope === "ROOM" && t.id === l.id)));
  const summary=useMemo(()=>summarize(activities,locations,progress,targetSchedule),[activities,locations,progress,targetSchedule]);
  const towers=useMemo(()=>[...new Set((board?.locations||[]).map(l=>l.tower))],[board?.locations]);
  const options=useMemo(()=>({
    activity:(board?.activities||[]).filter(a=>a.active).map(a=>[String(a.id),a.name]),
    tower:towers.map(t=>[t,t]),floor:naturalFloors(board?.locations||[]).filter(l=>matches(tower,l.tower)).map(l=>[String(l.id),l.path]),
    vendor:(board?.vendors||[]).map(v=>[String(v.id),v.name]),
    category:[...new Set((board?.activities||[]).filter(a=>a.active).map(a=>a.category||"Uncategorized"))].sort().map(c=>[c,c]),
    scope:scopes.map(s=>[s,s])
  }),[board?.activities,board?.locations,board?.vendors,towers,tower]);
  const reload = () => {if((scheduleDirty||draftCount)&&!window.confirm("Refresh without saving your changes?"))return;if(draftCount){setDrafts({});setUndoStack([]);}setRefresh((r) => r + 1);};
  const reorder=async(target:number)=>{if(!board||dragActivity==null||dragActivity===target)return;const ids=board.activities.map(a=>a.id).filter(id=>id!==dragActivity);ids.splice(board.activities.findIndex(a=>a.id===target),0,dragActivity);setDragActivity(null);try{await api.post(`/finishing/${project}/activities/reorder`,{ids});setBoard(b=>b?{...b,activities:ids.map((id,sequence)=>({...b.activities.find(a=>a.id===id)!,sequence}))}:b);}catch(e){setSaveNotice(errorText(e));}};
  const downloadReport=async(format:"pdf"|"xlsx")=>{setReportBusy(true);try{const r=await api.get(`/finishing/${project}/reports/${format}`,{params:{mode:reportMode,...(reportMode==="complete"?{}:Object.fromEntries(Object.entries(filters).filter(([,v])=>v.length).map(([k,v])=>[k,JSON.stringify(v)])))},responseType:"blob"});const url=URL.createObjectURL(r.data);const a=document.createElement("a");a.href=url;a.download=`finishing-${project}-${new Date(Date.now()+330*60000).toISOString().slice(0,19).replace(/[:T]/g,"-")}-IST.${format}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch{setSaveNotice("Unable to download report. Retry.");}finally{setReportBusy(false);}};
  const exportCsv = () => {
    const safe = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const records = [["Location","Tracking level","Activity","Vendor","Planned finish","Progress (%)","Status","Updated by","Updated at","Remarks"]];
    for (const a of activities) for (const l of locations) if (applies(a,l)) { const p = progress.get(key(a.id,l.id)); records.push([l.path,l.scope,a.name,board?.vendors.find((v) => v.id === a.vendorId)?.name || "",displayDate(a.plannedFinish),p?.status === "NOT_APPLICABLE" ? "" : String(p?.percent || 0),statusNames[p?.status || "NOT_STARTED"],p?.updatedByName || "",displayDateTime(p?.updatedAt),p?.remarks || ""]); }
    const url = URL.createObjectURL(new Blob(["\ufeff",records.map((r) => r.map(safe).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"})); const a = document.createElement("a"); a.href=url; a.download=`finishing-${project}-${new Date().toISOString().replace(/[:.]/g,"-")}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
  };
  if (!canRead) return <div className="ft-root"><p role="alert">You do not have permission to view finishing progress.</p></div>;
  return <div className={`ft-root ft-workspace ft-view-${view}${view==="progress"||view==="schedule"?" ft-data-entry":""}${mobile ? " ft-mobile" : ""}${focusMode&&(view==="progress"||view==="schedule")?" ft-focus-mode":""}`}>
    <header className="ft-header"><div><h1>Finishing Tracker</h1><p>{board?.project.name || "Project"}</p></div><div className="ft-actions">{(view==="progress"||view==="schedule")&&<button className="ft-icon" title={focusMode?"Exit full screen":"Full screen sheet"} aria-label={focusMode?"Exit full screen":"Full screen sheet"} onClick={()=>setFocusMode(v=>!v)}>{focusMode?<Minimize2 size={17}/>:<Maximize2 size={17}/>}</button>}<button className="ft-icon" title="Refresh" aria-label="Refresh" onClick={reload} disabled={loading||saving}><RefreshCw size={17}/></button><details className="ft-tools"><summary><Download size={15}/> Views & reports</summary><div className="ft-actions ft-views">
          <div className="ft-saved-view">
          <select aria-label="Saved views" disabled={deletingView} value={selectedView} onChange={e=>{setSelectedView(e.target.value);setViewError("");const saved=views.find(v=>String(v.id)===e.target.value);if(saved)changeFilters(Object.fromEntries(Object.keys(filters).map(k=>[k,Array.isArray(saved.config?.[k])?saved.config[k]:[]])));}}>
            <option value="">Saved views</option>{views.map(v=><option key={v.id} value={v.id}>{v.viewName}</option>)}
          </select>
          <button type="button" aria-label="Delete saved view" title="Delete saved view" disabled={!savedView||deletingView} onClick={()=>void deleteView()}><Trash2 size={16}/></button>
          </div>
          {viewError && <p role="alert" className="ft-error">{viewError}</p>}
          <button onClick={async()=>{const viewName=window.prompt("View name")?.trim();if(!viewName)return;if(views.some(v=>v.viewName===viewName)&&!window.confirm("Replace this view?"))return;try{const {data}=await api.post("/table-views",{tableId,viewName,config:filters});setViews(old=>[...old.filter(v=>v.id!==data.id),data]);}catch{setSaveNotice("Unable to save view.");}}}><Save size={15}/> Save view</button>
          <button onClick={()=>{changeFilters({tower:[],floor:[],vendor:[],category:[],scope:[],activity:[]});setSearch("");}}>Reset filters</button>
          <select aria-label="Report contents" value={reportMode} onChange={e=>setReportMode(e.target.value)}><option value="filtered">Filtered details</option><option value="dashboard">Dashboard summary</option><option value="complete">Complete details</option></select>
          <button disabled={reportBusy} onClick={()=>void downloadReport("pdf")}><Download size={15}/> PDF</button><button disabled={reportBusy} onClick={()=>void downloadReport("xlsx")}><Download size={15}/> Excel</button>
        </div></details><button onClick={exportCsv} disabled={!board||saving}><Download size={16}/> CSV</button>{canManage && <button className="ft-primary" disabled={saving||draftCount>0} onClick={() => setEditor(blank())}><Plus size={17}/> Add activity</button>}</div></header>
    {!!draftCount && <div className="ft-sheet-savebar"><strong>{draftCount} unsaved {draftCount===1?"change":"changes"}</strong><button type="button" disabled={saving} onClick={()=>{if(window.confirm("Discard all unsaved progress edits?")){setDrafts({});setUndoStack([]);setSaveNotice("");}}}>Discard</button><button className="ft-primary" disabled={saving} onClick={()=>void saveSheet()}><Save size={16}/>{saving?"Saving...":"Save changes"}</button></div>}
    {saveNotice && <p role="status" className="ft-sheet-notice">{saveNotice}</p>}
    {Object.values(drafts).some(d=>d.error) && <details className="ft-sheet-errors"><summary>Failed entries</summary>{Object.entries(drafts).filter(([,d])=>d.error).map(([id,d])=><div key={id}><strong>{d.label}</strong><small>{d.error}</small><button disabled={saving} onClick={()=>remember({[id]:null})}>Discard edit</button></div>)}</details>}
    <nav className="ft-tabs" aria-label="Finishing views">{(["dashboard","progress","schedule","analysis",...(canManage ? ["configuration"] : []),...(hasPermission("EXECUTION.FINISHING.LINK")?["links"]:[])] as typeof view[]).map((v) => <button key={v} aria-pressed={view === v} onClick={() => {if(v!==view&&(scheduleDirty||draftCount)&&!window.confirm("Leave this tab without saving changes?"))return;if(v!==view&&draftCount){setDrafts({});setUndoStack([]);}setFocusMode(false);setPage(0);setView(v as typeof view);}}>{v === "dashboard"||v==="analysis" ? <BarChart3 size={16}/> : v === "configuration" ? <Settings size={16}/> : null}{v==="links"?"Planning links":v[0].toUpperCase()+v.slice(1)}</button>)}</nav>
    {error && <div role="alert" className="ft-error">{error} <button onClick={reload}>Retry</button></div>}
    {loading && <p role="status" className="ft-empty">Loading finishing tracker...</p>}
    {board && !loading && <>
      {view !== "configuration"&&view!=="links" && <>
        {view!=="dashboard"&&<section className="ft-metrics" aria-label="Finishing summary"><div><span>Weighted completion</span><strong>{summary.percent}%</strong><progress value={summary.percent} max={100}/></div><div><span>Closed work items</span><strong>{summary.done}<small> / {summary.count}</small></strong></div><div><span>Awaiting verification</span><strong>{summary.pendingVerification}</strong></div><div><span>Overdue</span><strong className={summary.overdue ? "ft-alert-text" : ""}>{summary.overdue}</strong></div><div><span>On hold</span><strong>{summary.hold}</strong></div></section>}
        <div className="ft-entry-controls"><div className="ft-filters">
          {Object.entries(options).map(([field,options])=><details onToggle={e=>{const active=e.currentTarget;if(active.open)active.parentElement?.querySelectorAll("details[open]").forEach(el=>{if(el!==active)el.removeAttribute("open");});}} key={field} className="ft-multi"><summary>{field==="scope"?"Level":field} · {filters[field].length||"All"}</summary>
            <div><button onClick={()=>changeFilters({...filters,[field]:[],...(field==="tower"?{floor:[]}:{})})}>Clear</button>
              {options.map(([id,label])=><label key={id}><input type="checkbox" checked={filters[field].includes(id)} onChange={e=>changeFilters({...filters,[field]:e.target.checked?[...filters[field],id]:filters[field].filter(v=>v!==id),...(field==="tower"?{floor:[]}:{})})}/>{label}</label>)}
            </div></details>)}
        </div>{(view==="progress"||view==="schedule")&&<div className="ft-filter-actions"><button className="ft-column-trigger" aria-expanded={columnMenu} onClick={()=>setColumnMenu(v=>!v)}><Columns3 size={15}/> Columns {visibleActivities.length}/{activities.length}</button>{columnMenu&&<div className="ft-column-menu"><header><strong>Visible activities</strong><button onClick={()=>setHiddenColumns(new Set())}>Show all</button><button onClick={()=>setColumnMenu(false)} aria-label="Close column menu"><X size={14}/></button></header>{activities.map(a=><label key={a.id} className="ft-checkbox"><input type="checkbox" checked={!hiddenColumns.has(a.id)} onChange={e=>setHiddenColumns(old=>{const next=new Set(old);if(e.target.checked)next.delete(a.id);else next.add(a.id);return next;})}/>{a.name}</label>)}</div>}</div>}{view==="progress"&&<label className="ft-search"><Search size={16}/><input placeholder="Search location" aria-label="Search location" value={search} onChange={(e) => {setSearch(e.target.value);setPage(0);}}/></label>}<button className="ft-reset" title="Reset filters" aria-label="Reset filters" onClick={()=>{changeFilters({tower:[],floor:[],vendor:[],category:[],scope:[],activity:[]});setSearch("");}}><X size={15}/></button></div>
      </>}
      {view==="dashboard"&&<><div className="ft-actions"><button aria-pressed={!charts} onClick={()=>setCharts(false)}>Classic</button><button aria-pressed={charts} onClick={()=>setCharts(true)}>Charts</button></div>
        {charts?<FinishingCharts summary={summary} groups={[
          {title:"Towers", rows:towers.filter(t=>matches(tower,t)).map(t=>({name:t,s:summarize(activities,locations.filter(l=>l.tower===t),progress,targetSchedule)}))},
          {title:"Activities", rows:activities.map(a=>({name:a.name,s:summarize([a],locations,progress,targetSchedule)}))}
        ]}/>: 
        <FinishingDashboard activities={activities} locations={locations} progress={progress} schedule={targetSchedule} towers={towers.filter(t=>matches(tower,t))} tower="" onTower={t=>changeFilters({...filters,tower:tower.length===1&&tower[0]===t?[]:[t],floor:[]})} onFloor={(t,f)=>changeFilters({...filters,tower:[t],floor:floor.length===1&&floor[0]===f?[]:[f]})}/>}</>}
      {view==="schedule"&&<FinishingSchedule project={project} activities={visibleActivities} locations={locations} progress={progress} schedule={targetSchedule} canPlan={hasPermission("EXECUTION.FINISHING.SCHEDULE")} onSaved={mergeSchedule} onMaster={setEditor} onDirty={setScheduleDirty}/>}
      {view === "progress" && <>
        {focusMode&&<div className="ft-segment" aria-label="Full screen entry mode"><button aria-pressed={quickStatus} onClick={()=>setQuickStatus(true)}>NS / WIP / Completed</button><button aria-pressed={!quickStatus} onClick={()=>setQuickStatus(false)}>Configured entry</button></div>}
        {!columns.length || !sheetRows.length ? <div className="ft-empty"><h2>{!columns.length ? "No activities configured" : "No matching locations"}</h2><p>{!columns.length ? "Configure finishing activities." : "Select another floor or check the Quality floor and unit structure."}</p>{!columns.length && canManage && <button className="ft-primary" onClick={() => setEditor(blank())}><Plus size={16}/> Add activity</button>}</div> :
        <FinishingProgressSheet treeLevel={treeLevel} onTreeLevel={setTreeLevel} key={`${visibleActivities.map(a=>a.id).join(",")}:${treeLevel}:${appliedSearch}:${page}:${sheetRows.map(locationKey).join(",")}`} rows={sheetRows} allLocations={pageLocations} roomLocations={roomLocations} columns={columns} progress={progress} drafts={drafts} editable={hasPermission("EXECUTION.FINISHING.UPDATE")} busy={saving} onChange={remember} canUndo={!!undoStack.length} onUndo={()=>{setDrafts(undoStack[undoStack.length-1]);setUndoStack(old=>old.slice(0,-1));}} onDetail={(a,l)=>setSelection({a:activities.find(item=>item.id===a.id)||a,l})}/>}
        <div className="ft-pager"><span>{pages[currentPage]} · {pages.length?currentPage+1:0} of {pages.length} towers · {sheetRows.length} locations</span><button disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>Previous</button><button disabled={currentPage+1>=pages.length} onClick={()=>setPage(currentPage+1)}>Next</button></div>
      </>}
      {view === "analysis" && (!board.fullAccess||optionsReady) && <div className="ft-analysis">{[
        { title: "By activity", groups: activities.map((a) => ({ name: a.name, stats: summarize([a],locations,progress) })) },
        { title: "By tower / block", groups: towers.filter((t) => matches(tower,t)).map((t) => ({name:t,stats:summarize(activities,locations.filter((l)=>l.tower===t),progress)})) },
        { title: "By vendor", groups: [...board.vendors.map((v) => ({id:v.id,name:v.name})),{id:null,name:"Unassigned"}].filter((v) => matches(vendor,v.id)).map((v) => ({name:v.name,stats:summarize(activities.filter((a)=>a.vendorId===v.id),locations,progress)})) },
        { title: "By linked schedule activity", groups: board.schedule.filter((s)=>activities.some((a)=>a.scheduleActivityId===s.id)).map((s)=>({name:s.activityName,stats:summarize(activities.filter((a)=>a.scheduleActivityId===s.id),locations,progress)})) },
        { title: "By floor", groups: locations.filter((l)=>l.scope==="FLOOR").map((l)=>({name:l.path,stats:summarize(activities,descendants(l),progress)})) },
        { title: "By unit (including rooms)", groups: locations.filter((l)=>l.scope==="UNIT").map((l)=>({name:l.path,stats:summarize(activities,descendants(l),progress)})) },
      ].map((group) => <section key={group.title}><h2>{group.title}</h2>{group.groups.filter((g)=>g.stats.count).map((g,i) => <div className="ft-bar-row" key={i}><span>{g.name}</span><progress value={g.stats.percent} max={100}/><strong>{g.stats.percent}%</strong><small>{g.stats.done}/{g.stats.count} closed · {g.stats.overdue} overdue</small></div>)}{!group.groups.some((g)=>g.stats.count) && <p className="ft-empty">No applicable work items.</p>}</section>)}</div>}
      {view==="links"&&(!board.fullAccess||optionsReady)&&<FinishingPlanningLinks project={project} board={board} onSaved={()=>setRefresh(r=>r+1)} onDirty={setScheduleDirty}/>}
      {view === "configuration" && canManage && <div className="ft-table-wrap"><table className="ft-config"><thead><tr><th>Activity</th><th>Level</th><th>Entry mode</th><th>Weight</th><th>Vendor</th><th>Finish</th><th>State</th><th>Action</th></tr></thead><tbody>{board.activities.map((a) => <tr key={a.id} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void reorder(a.id);}}><td><div className="ft-actions"><button draggable aria-label={`Drag ${a.name} to reorder`} title="Drag to change sequence" onDragStart={e=>{setDragActivity(a.id);e.dataTransfer.setData("text/plain",String(a.id));}} onDragEnd={()=>setDragActivity(null)}><GripVertical size={16}/></button><strong>{a.name}</strong></div><small>{a.description}</small></td><td>{a.scope}</td><td>{a.entryMode==="STATUS"?"Three-state":"Percentage"}</td><td>{a.weight}</td><td>{board.vendors.find((v) => v.id===a.vendorId)?.name || "Unassigned"}</td><td>{displayDate(a.plannedFinish)}</td><td>{a.active ? "Active" : "Archived"}</td><td><div className="ft-config-actions"><button disabled={saving||deleting||!!draftCount} onClick={()=>setEditor(a)}>Edit</button><button className="ft-icon ft-delete" aria-label={`Delete ${a.name}`} title="Delete activity and all recorded progress" disabled={saving||deleting||!!draftCount} onClick={()=>{setDeleteError("");setDeleteTarget(a);}}><Trash2 size={16}/></button></div></td></tr>)}</tbody></table>{!board.activities.length && <div className="ft-empty">No activities configured. <button onClick={()=>setEditor(blank())}>Add activity</button></div>}</div>}
    </>}
    {editor && board && optionsReady && <ActivityEditor board={board} initial={editor} close={()=>setEditor(null)} saved={()=>{setEditor(null);reload();}}/>}
    {deleteTarget && board && <Modal title="Delete finishing activity" close={()=>{if(!deleting)setDeleteTarget(null);}}>
      <div className="ft-form">
        <strong>{deleteTarget.name} ({deleteTarget.scope})</strong>
        <p>This permanently deletes the master activity, all its recorded progress and update history across the project. The action cannot be undone.</p>
        <p>{board.progress.filter(p=>p.activityId===deleteTarget.id).length} recorded location entries will be removed.</p>
        {board.activities.some(a=>a.predecessorId===deleteTarget.id) && <p role="alert" className="ft-error">Remove predecessor links from {board.activities.filter(a=>a.predecessorId===deleteTarget.id).map(a=>a.name).join(", ")} before deleting.</p>}
        {deleteError && <p role="alert" className="ft-error">{deleteError}</p>}
        <footer><button disabled={deleting} onClick={()=>setDeleteTarget(null)}>Cancel</button><button className="ft-danger" disabled={deleting||saving||!!draftCount||board.activities.some(a=>a.predecessorId===deleteTarget.id)} onClick={()=>void deleteActivity()}>{deleting?"Deleting...":"Delete permanently"}</button></footer>
      </div>
    </Modal>}
    {selection && <ProgressEditor project={project} activity={selection.a} location={selection.l} prior={progress.get(key(selection.a.id,selection.l.id))} pending={drafts[key(selection.a.id,selection.l.id)]} close={()=>setSelection(null)} saved={(p)=>{mergeSaved(p);setDrafts(old=>{const next={...old};delete next[key(p.activityId,p.targetId)];return next;});setUndoStack([]);setSelection(null);}}/>}
  </div>;
}

export default function FinishingTracker() {
  const { projectId } = useParams();
  const [projects, setProjects] = useState<{id:number;name:string;type:string}[]>([]);
  const [error, setError] = useState("");
  useEffect(() => { if (!projectId) api.get("/eps").then((r)=>setProjects(r.data.filter((n:{type:string})=>n.type==="PROJECT"))).catch((e)=>setError(errorText(e))); },[projectId]);
  if (projectId) return <FinishingWorkspace key={projectId} project={Number(projectId)}/>;
  return <div className="ft-root"><header className="ft-header"><h1>Finishing Tracker</h1></header>{error && <p role="alert">{error}</p>}<div className="ft-field-list">{projects.map((p)=><Link key={p.id} to={`/dashboard/projects/${p.id}/planning?view=finishing`}>{p.name}<ChevronRight size={18}/></Link>)}</div></div>;
}
