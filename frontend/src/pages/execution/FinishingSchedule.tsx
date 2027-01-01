import { useEffect, useMemo, useState, useRef, type KeyboardEvent } from "react";
import { useSheetWindow } from "./useSheetWindow";
import { ArrowDownToLine, ArrowRightToLine, ChevronDown, ChevronRight, ClipboardPaste, Copy, History, Save, Undo2, X } from "lucide-react";
import api from "../../api/axios";
import { displayDate, displayDateTime } from "../../utils/display-date";
import { applies, hierarchyRows, key, locationKey, naturalFloors, targetEditable, type Activity, type Location, type Progress, type TargetSchedule } from "./finishing-model";

type Props = { project: number; activities: Activity[]; locations: Location[]; progress: Map<string, Progress>; schedule: Map<string, TargetSchedule>; canPlan: boolean; onSaved: (records: TargetSchedule[]) => void; onMaster: (a: Activity) => void; onDirty: (dirty: boolean) => void };
type Field = "plannedFinish" | "achievedFinish";
type Edit = { plannedFinish?: string | null; achievedFinish?: string | null; revision: number };
type Point = { row: number; col: number };
type HistoryEntry = { id: number; before: Record<string,string|null>; after: Record<string,string|null>; actorName: string; createdAt: string };
const fields: Field[] = ["plannedFinish"];
const fieldLabels: Record<string,string> = {plannedStart:"Planned start",plannedFinish:"Planned completion",achievedFinish:"Achieved completion",plannedOverride:"Location override"};
const errorText = (e: unknown) => {const error=(e as {response?:{data?:{message?:string|string[]}}}).response?.data?.message;return Array.isArray(error)?error.join(" "):error||"Unable to complete request.";};
export function parseDateCell(text:string): string | null {
  const value=text.trim();
  const dmy=/^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(value);
  const iso=dmy?`${dmy[3]}-${dmy[2]}-${dmy[1]}`:value;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(iso))return null;
  const date=new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===iso?iso:null;
}

export default function FinishingSchedule({project,activities,locations,progress,schedule,canPlan,onSaved,onMaster,onDirty}:Props) {

  const [collapsed,setCollapsed]=useState<Set<string>>(new Set());
  const [page,setPage]=useState(0);
  const [edits,setEdits]=useState<Record<string,Edit>>({});
  const [undo,setUndo]=useState<Record<string,Edit>[]>([]);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [selection,setSelection]=useState({anchor:{row:0,col:0},end:{row:0,col:0}});
  const [applyDate,setApplyDate]=useState("");
  const [showClosed,setShowClosed]=useState(false);
  const [history,setHistory]=useState<{title:string; entries?:HistoryEntry[]; error?:string}|null>(null);
  const grid=useRef<HTMLDivElement>(null);
  const dragging=useRef(false);
  const columns=useMemo(()=>activities.filter(a=>(showClosed||locations.some(l=>applies(a,l)&&targetEditable(progress.get(key(a.id,l.id)))))).flatMap(a=>fields.map(field=>({a,field}))),[activities,locations,progress,showClosed]);
  const byFloor=useMemo(()=>{const map=new Map<number,Location[]>();for(const l of locations){const list=map.get(l.floorId)||[];list.push(l);map.set(l.floorId,list);}return map;},[locations]);
  const towers=[...new Set(naturalFloors(locations).map(l=>l.tower))];
  const current=Math.min(page,Math.max(0,towers.length-1));
  const rows=useMemo(()=>hierarchyRows(locations.filter(l=>l.tower===towers[current]),collapsed),[locations,towers[current],collapsed]);
  const windowed=useSheetWindow(grid,rows,columns.length+1,74);
  const today=new Date(Date.now()+330*60000).toISOString().slice(0,10);
  const descendants=(l:Location)=>(byFloor.get(l.floorId)||[]).filter(t=>l.scope==="FLOOR"||(l.scope==="UNIT"?t.unitId===l.id:t.scope==="ROOM"&&t.id===l.id));
  const targets=(l:Location,a:Activity)=>descendants(l).filter(t=>applies(a,t)&&progress.get(key(a.id,t.id))?.status!=="NOT_APPLICABLE");
  const canEdit=(field:Field)=>!busy&&canPlan&&field==="plannedFinish";
  const valueFor=(a:Activity,l:Location,field:Field)=>{const id=key(a.id,l.id),e=edits[id],s=schedule.get(id);const p=progress.get(id);if(field==="achievedFinish")return p?.completedOn||null;if(p?.percent===100)return p.completedTargetDate||null;const value=e?.[field]!==undefined?e[field]:s?.[field];return value||a.plannedFinish;};
  const cell=(point:Point)=>{const l=rows[point.row],c=columns[point.col];if(!l||!c)return null;const list=targets(l,c.a);const percent=list.length?Math.round(list.reduce((sum,t)=>sum+(progress.get(key(c.a.id,t.id))?.percent||0),0)/list.length):0;const pending=list.filter(t=>targetEditable(progress.get(key(c.a.id,t.id))));const values=[...new Set((pending.length?pending:list).map(t=>valueFor(c.a,t,c.field)))];return {...c,l,list,pending,percent,mixed:values.length>1,value:values.length===1?values[0]:null};};
  const variance=(a:Activity,l:Location)=>{const planned=valueFor(a,l,"plannedFinish"),actual=valueFor(a,l,"achievedFinish");if(planned&&actual){const days=Math.round((Date.parse(actual)-Date.parse(planned))/86400000);return `${days>0?"+":""}${days}d`; }return planned&&planned<today&&!actual?"Overdue":"";};
  const bounds={top:Math.min(selection.anchor.row,selection.end.row),bottom:Math.max(selection.anchor.row,selection.end.row),left:Math.min(selection.anchor.col,selection.end.col),right:Math.max(selection.anchor.col,selection.end.col)};
  const selected=()=>Array.from({length:bounds.bottom-bounds.top+1},(_,r)=>Array.from({length:bounds.right-bounds.left+1},(_,c)=>({row:bounds.top+r,col:bounds.left+c}))).flat();
  const stage=(changes:{point:Point;value:string|null}[])=>{
    const next={...edits};let skipped=0,affected=0;
    for(const {point,value} of changes){const c=cell(point);if(!c||!c.pending.length||!canEdit(c.field)){skipped++;continue;}
      for(const t of c.pending){const id=key(c.a.id,t.id),old=next[id]||{revision:schedule.get(id)?.revision||0};const saved=schedule.get(id)?.[c.field]??null;const edit={...old};if(value===saved)delete edit[c.field];else edit[c.field]=value;if(edit.plannedFinish===undefined&&edit.achievedFinish===undefined)delete next[id];else next[id]=edit;affected++;}
    }
    if(affected){setUndo(old=>[...old.slice(-19),edits]);setEdits(next);}
    setMessage(skipped?`${skipped} cells skipped: unavailable, invalid or not permitted.`:"");
  };
  const copy=()=>Array.from({length:bounds.bottom-bounds.top+1},(_,r)=>Array.from({length:bounds.right-bounds.left+1},(_,c)=>{const v=cell({row:bounds.top+r,col:bounds.left+c});return v?.value?displayDate(v.value):"";}).join("\t")).join("\n");
  const paste=(text:string)=>{const data=text.replace(/\r\n/g,"\n").replace(/\r/g,"\n").replace(/\n$/,"").split("\n").map(r=>r.split("\t"));const raw=data.length===1&&data[0].length===1?selected().map(point=>({point,text:data[0][0]})):data.flatMap((row,r)=>row.map((text,c)=>({point:{row:bounds.top+r,col:bounds.left+c},text})));let invalid=0;const valid=raw.flatMap(({point,text})=>{if(!text.trim())return [];const value=parseDateCell(text);if(!value){invalid++;return [];}return [{point,value}];});stage(valid);if(invalid)setMessage(`${invalid} invalid dates skipped. Use DD-MM-YYYY or YYYY-MM-DD.`);};
  const fill=(direction:"down"|"right")=>stage(selected().flatMap(point=>{const source=cell(direction==="down"?{row:bounds.top,col:point.col}:{row:point.row,col:bounds.left});return (direction==="down"?point.row>bounds.top:point.col>bounds.left)&&source?.value?[{point,value:source.value}]:[];}));
  const select=(p:Point,extend=false)=>setSelection(old=>({anchor:extend?old.anchor:p,end:p}));
  const resetSelection=()=>setSelection({anchor:{row:0,col:0},end:{row:0,col:0}});
  const sheetIdentity=rows.map(locationKey).join(',')+'|'+columns.map(c=>c.a.id).join(',');
  useEffect(()=>{setSelection({anchor:{row:0,col:0},end:{row:0,col:0}});},[sheetIdentity]);
  const keyboard=(e:KeyboardEvent<HTMLElement>,p:Point)=>{const moves:Record<string,number[]>={ArrowDown:[1,0],ArrowUp:[-1,0],ArrowRight:[0,1],ArrowLeft:[0,-1]};if(moves[e.key]){e.preventDefault();const [r,c]=moves[e.key];const next={row:Math.max(0,Math.min(rows.length-1,p.row+r)),col:Math.max(0,Math.min(columns.length-1,p.col+c))};select(next,e.shiftKey);windowed.reveal(next.row);grid.current?.querySelector<HTMLElement>(`[data-date-cell="${next.row}:${next.col}"]`)?.focus();}else if((e.ctrlKey||e.metaKey)&&["d","r"].includes(e.key.toLowerCase())){e.preventDefault();fill(e.key.toLowerCase()==="d"?"down":"right");}};
  useEffect(()=>{const end=()=>{dragging.current=false;};window.addEventListener("pointerup",end);return()=>window.removeEventListener("pointerup",end);},[]);
  const save=async()=>{
    setBusy(true);setMessage("");setUndo([]);
    const entries=Object.entries(edits);
    let saved=0;
    const failed:Record<string,string>={};
    for(let offset=0;offset<entries.length;offset+=100){
      const chunk=entries.slice(offset,offset+100);
      try{
        const {data}=await api.put<{saved:TargetSchedule[];errors:{activityId:number;targetId:number;error:string}[]}>(`/finishing/${project}/schedule/batch`,{entries:chunk.map(([id,edit])=>{
          const [activityId,targetId]=id.split(":").map(Number);
          return {...edit,activityId,targetId};
        })});
        onSaved(data.saved);
        setEdits(old=>{const next={...old};for(const r of data.saved)delete next[key(r.activityId,r.targetId)];return next;});
        saved+=data.saved.length;
        for(const item of data.errors)failed[key(item.activityId,item.targetId)]=item.error;
      }catch(e){for(const [id] of entries.slice(offset))failed[id]=errorText(e);break;}
    }
    setErrors(failed);setMessage(`${saved} dates saved; ${Object.keys(failed).length} failed.`);setBusy(false);
  };
  const dirty=Object.keys(edits).length;
  useEffect(()=>{onDirty(!!dirty||busy);return()=>onDirty(false);},[dirty,busy,onDirty]);
  const openHistory=async(a:Activity,l?:Location)=>{const title=`${a.name} / ${l?.path||"Baseline"}`;setHistory({title});try{const {data}=await api.get<HistoryEntry[]>(`/finishing/${project}/activities/${a.id}/targets/${l?.id||0}/schedule/history`);setHistory(h=>h?.title===title?{title,entries:data}:h);}catch(e){setHistory(h=>h?.title===title?{title,error:errorText(e)}:h);}};
  return <div className="ft-schedule">
    <details className="ft-dash-panel ft-baselines"><summary>Activity baseline dates</summary><div className="ft-dash-table-wrap"><table><thead><tr><th>Activity</th><th>Tracking level</th><th>Planned start</th><th>Planned completion</th><th>Actions</th></tr></thead><tbody>{activities.map(a=><tr key={a.id}><td>{a.name}</td><td>{a.scope}</td><td>{displayDate(a.plannedStart)}</td><td>{displayDate(a.plannedFinish)}</td><td><div className="ft-actions">{canPlan&&<button disabled={busy||!!dirty} onClick={()=>onMaster(a)}>Edit dates</button>}<button title="Baseline date history" onClick={()=>void openHistory(a)}><History size={15}/> History</button></div></td></tr>)}</tbody></table></div></details>
    <section className="ft-dash-panel"><header className="ft-schedule-toolbar"><h2>Location completion schedule</h2><button onClick={()=>{setCollapsed(new Set());resetSelection();}}>Expand all</button><button onClick={()=>{setCollapsed(new Set(locations.filter(l=>l.scope!=="ROOM").map(locationKey)));resetSelection();}}>Collapse all</button><label className="ft-checkbox"><input type="checkbox" checked={showClosed} onChange={e=>{setShowClosed(e.target.checked);resetSelection();}}/> Show completed</label><span>{dirty} unsaved entries</span><button disabled={busy||!dirty} onClick={()=>{if(window.confirm("Discard unsaved schedule dates?")){setEdits({});setErrors({});setUndo([]);}}}>Discard</button><button className="ft-primary" disabled={busy||!dirty} onClick={()=>void save()}><Save size={15}/> {busy?"Saving...":"Save dates"}</button></header>
      <div className="ft-sheet-toolbar"><button onClick={()=>{if(!navigator.clipboard){setMessage("Use Ctrl+C to copy selected dates.");return;}navigator.clipboard.writeText(copy()).catch(()=>setMessage("Use Ctrl+C to copy selected dates."));}}><Copy size={15}/> Copy</button><button disabled={busy||!canPlan} onClick={()=>{if(!navigator.clipboard){setMessage("Use Ctrl+V to paste dates.");return;}navigator.clipboard.readText().then(paste).catch(()=>setMessage("Use Ctrl+V to paste dates."));}}><ClipboardPaste size={15}/> Paste</button><select aria-label="Tree level" value="" onChange={e=>{const level=e.target.value;setCollapsed(new Set(locations.filter(l=>level==="floor"?l.scope!=="ROOM":level==="unit"?l.scope==="UNIT":false).map(locationKey)));resetSelection();}}><option value="" disabled>Tree level</option><option value="floor">Floors</option><option value="unit">Units</option><option value="room">Rooms</option></select><button disabled={busy||bounds.top===bounds.bottom} onClick={()=>fill("down")}><ArrowDownToLine size={15}/> Fill down</button><button disabled={busy||bounds.left===bounds.right} onClick={()=>fill("right")}><ArrowRightToLine size={15}/> Fill right</button><button disabled={busy||!undo.length} onClick={()=>{setEdits(undo[undo.length-1]);setUndo(old=>old.slice(0,-1));}}><Undo2 size={15}/> Undo</button><input className="ft-schedule-apply" aria-label="Date for selected cells" type="date" value={applyDate} onChange={e=>setApplyDate(e.target.value)} onKeyDown={e=>{if(e.ctrlKey&&e.key==="Enter"&&applyDate){e.preventDefault();stage(selected().map(point=>({point,value:applyDate})));}}}/><button disabled={busy||!applyDate} onClick={()=>stage(selected().map(point=>({point,value:applyDate})))}>Apply date</button><button disabled={busy||!canPlan} onClick={()=>{if(window.confirm("Clear selected target date overrides, including applicable incomplete children?"))stage(selected().map(point=>({point,value:null})));}}>Clear dates</button></div>
      {message&&<p role="status" className="ft-sheet-notice">{message}</p>}{Object.keys(errors).length>0&&<div className="ft-error">{Object.entries(errors).map(([id,error])=><p key={id}>{id}: {error}</p>)}</div>}
      <div ref={grid} className="ft-table-wrap ft-schedule-grid" onCopy={e=>{if(e.target instanceof HTMLInputElement)return;e.preventDefault();e.clipboardData.setData("text/plain",copy());}} onPaste={e=>{e.preventDefault();paste(e.clipboardData.getData("text/plain"));}}><table className="ft-date-matrix"><thead><tr><th rowSpan={2}>Location</th>{columns.filter(c=>c.field==="plannedFinish").map(({a})=><th colSpan={1} key={a.id}>{a.name}<small>{a.scope}</small></th>)}</tr><tr>{columns.map(({a,field})=><th key={`${a.id}:${field}`}>Target date</th>)}</tr></thead><tbody>{windowed.above}{windowed.visible.map((l,index)=>{const r=windowed.first+index;const parent=l.scope!=="ROOM"&&descendants(l).some(t=>t.scope!==l.scope);const closed=collapsed.has(locationKey(l));return <tr data-location={locationKey(l)} key={locationKey(l)} className={`ft-row-${l.scope.toLowerCase()}`}><th><div className={`ft-location-label ft-date-level-${l.scope.toLowerCase()}`} title={l.path}>{parent?<button className="ft-tree-toggle" aria-label={`${closed?"Expand":"Collapse"} ${l.path}`} onClick={()=>{setCollapsed(old=>{const next=new Set(old);if(closed)next.delete(locationKey(l));else next.add(locationKey(l));return next;});resetSelection();}}>{closed?<ChevronRight size={14}/>:<ChevronDown size={14}/>}</button>:<span className="ft-tree-spacer"/>}<div><strong>{l.name}</strong>{l.scope==="FLOOR"&&<small>{l.tower}</small>}</div></div></th>{columns.map(({a,field},c)=>{const p={row:r,col:c},v=cell(p)!;const active=r>=bounds.top&&r<=bounds.bottom&&c>=bounds.left&&c<=bounds.right;const own=v.list.length===1&&v.list[0].scope===l.scope;const label=`${fieldLabels[field]}: ${l.path}, ${a.name}`;const changed=v.list.some(t=>edits[key(a.id,t.id)]?.[field]!==undefined);return <td key={`${a.id}:${field}`} className={`${active?"ft-date-selected ":""}${changed?"ft-date-dirty":""}`} data-date-cell={`${r}:${c}`} tabIndex={0} onPointerDown={e=>{if(e.target instanceof HTMLInputElement||e.target instanceof HTMLButtonElement)return;dragging.current=true;select(p,e.shiftKey);}} onPointerEnter={()=>{if(dragging.current)setSelection(old=>({...old,end:p}));}} onKeyDown={e=>{if(e.target===e.currentTarget)keyboard(e,p);}}>{v.list.length>0&&(showClosed||v.pending.length>0)&&<div className="ft-date-cell"><button className="ft-date-select" title={v.mixed?"Mixed child dates":`${v.list.length} applicable targets`} aria-label={`Select ${label}`} onClick={e=>{select(p,e.shiftKey);grid.current?.querySelector<HTMLElement>(`[data-date-cell="${r}:${c}"]`)?.focus();}}>{!own?`${v.percent}% · ${v.pending.length}/${v.list.length} open`:`${progress.get(key(a.id,l.id))?.percent||0}% · ${progress.get(key(a.id,l.id))?.status==="IN_PROGRESS"?"WIP":progress.get(key(a.id,l.id))?.status==="COMPLETED"||progress.get(key(a.id,l.id))?.status==="VERIFIED"?"Completed":progress.get(key(a.id,l.id))?.status==="ON_HOLD"?"On hold":"NS"}`}</button>{canEdit(field)&&v.pending.length>0?<input type="date" aria-label={label} title={v.mixed?"Mixed dates; setting a date applies to all applicable descendants":label} value={v.value||""} onFocus={()=>{if(!active)select(p);}} onChange={e=>stage([{point:p,value:e.target.value||null}])} onKeyDown={e=>{if(e.ctrlKey&&e.key==="Enter"){e.preventDefault();stage(selected().map(point=>({point,value:e.currentTarget.value||null})));}}}/>:<strong>{displayDate(v.value)}</strong>}<small>{v.mixed?"Mixed dates":displayDate(v.value)}{own&&variance(a,l)?` · ${variance(a,l)}`:""}{own&&progress.get(key(a.id,l.id))?.completedOn?` · Achieved ${displayDate(progress.get(key(a.id,l.id))?.completedOn)}`:""}{own&&field==="plannedFinish"&&!schedule.get(key(a.id,l.id))?.plannedFinish&&!changed&&a.plannedFinish?" · baseline":""}</small>{own&&field==="plannedFinish"&&<button className="ft-date-history" title="Date history" aria-label={`Date history: ${l.path}, ${a.name}`} onClick={()=>void openHistory(a,l)}><History size={14}/></button>}</div>}</td>;})}</tr>;})}{windowed.below}</tbody></table>{!rows.length&&<p className="ft-empty">No applicable locations.</p>}</div>
      <div className="ft-pager"><span>{towers[current]} · {towers.length?current+1:0} of {towers.length} towers</span><button disabled={!current} onClick={()=>{setPage(current-1);resetSelection();}}>Previous</button><button disabled={current+1>=towers.length} onClick={()=>{setPage(current+1);resetSelection();}}>Next</button></div></section>
      {history&&<div className="ft-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setHistory(null);}}><section className="ft-dialog" role="dialog" aria-modal="true" aria-label="Schedule date history"><header><h2>Schedule date history</h2><button className="ft-icon" aria-label="Close history" onClick={()=>setHistory(null)}><X size={18}/></button></header><div className="ft-form"><strong>{history.title}</strong>{history.error?<p role="alert">{history.error}</p>:!history.entries?<p>Loading...</p>:!history.entries.length?<p>No saved date changes yet.</p>:history.entries.map(h=><div key={h.id} className="ft-date-history-entry"><strong>{h.actorName}</strong><small>{displayDateTime(h.createdAt)}</small>{Object.keys(h.after).filter(f=>h.before[f]!==h.after[f]).map(f=><div key={f}><span>{fieldLabels[f]||f}</span><span>{displayDate(h.before[f])} → {displayDate(h.after[f])}</span></div>)}</div>)}</div></section></div>}
    </div>;
}
