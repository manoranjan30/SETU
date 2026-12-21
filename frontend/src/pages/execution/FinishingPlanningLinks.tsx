import {useEffect,useMemo,useState} from "react";
import {Save} from "lucide-react";
import api from "../../api/axios";
import {applies,hierarchyRows,type Board} from "./finishing-model";

export default function FinishingPlanningLinks({project,board,onSaved,onDirty}:{project:number;board:Board;onSaved:()=>void;onDirty:(dirty:boolean)=>void}) {
  const [activityId,setActivityId]=useState(0);
  const [links,setLinks]=useState<Record<string,number>>({});
  const [search,setSearch]=useState("");
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [dirty,setDirty]=useState(false);
  useEffect(()=>{onDirty(dirty);return()=>onDirty(false);},[dirty,onDirty]);
  const activity=board.activities.find(a=>a.id===activityId);
  const locations=useMemo(()=>activity?hierarchyRows(board.locations).filter(l=>applies(activity,l)&&l.path.toLowerCase().includes(search.toLowerCase())):[],[activity,board.locations,search]);
  const save=async()=>{setBusy(true);try{await api.put(`/finishing/${project}/activities/${activityId}/planning-links`,{links});setDirty(false);setMessage("Planning mappings saved and progress synchronized.");onSaved();}catch(e){setMessage((e as {response?:{data?:{message?:string}}}).response?.data?.message||"Unable to save planning mappings.");}finally{setBusy(false);}};
  return <section className="ft-dash-panel"><header><h2>Planning activity mappings</h2><label>Finishing activity<select value={activityId||""} disabled={busy} onChange={e=>{if(dirty&&!window.confirm("Discard unsaved mappings?"))return;const id=Number(e.target.value);setActivityId(id);setLinks({...board.activities.find(a=>a.id===id)?.planningLinks});setDirty(false);}}><option value="">Select finishing activity</option>{board.activities.filter(a=>a.active).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label><label>Location<input value={search} onChange={e=>setSearch(e.target.value)}/></label><button className="ft-primary" disabled={!activity||!dirty||busy} onClick={()=>void save()}><Save size={16}/> Save mappings</button></header>{message&&<p role="status" className="ft-sheet-notice">{message}</p>}<div className="ft-table-wrap"><table><thead><tr><th>Finishing location</th><th>Planning source activity</th><th>Progress source</th></tr></thead><tbody>{locations.map(l=><tr key={l.id}><td>{l.path}</td><td><select aria-label={`Planning activity: ${l.path}`} value={links[l.id]||""} disabled={busy} onChange={e=>{setDirty(true);setLinks(old=>{const next={...old};if(e.target.value)next[l.id]=Number(e.target.value);else delete next[l.id];return next;});}}><option value="">Independent / manual</option>{board.schedule.map(s=><option key={s.id} value={s.id}>{s.activityCode} - {s.activityName}</option>)}</select></td><td>{links[l.id]?"Planning (automatic)":"Manual finishing progress"}</td></tr>)}</tbody></table>{!locations.length&&<p className="ft-empty">Select an activity with applicable locations.</p>}</div></section>;
}
