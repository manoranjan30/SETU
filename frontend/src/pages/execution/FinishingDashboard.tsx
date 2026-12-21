import { useMemo, useState } from "react";
import { summarize, type Activity, type Location, type Progress, type TargetSchedule } from "./finishing-model";

type Props = { activities: Activity[]; locations: Location[]; progress: Map<string, Progress>; schedule: Map<string, TargetSchedule>; onTower: (tower: string) => void; onFloor: (tower: string, floor: string) => void; towers: string[]; tower: string };
export default function FinishingDashboard({activities,locations,progress,schedule,onTower,onFloor,towers,tower}: Props) {
  const [selected,setSelected]=useState<number|null>(null);
  const [sort,setSort]=useState("sequence");
  const stats=useMemo(()=>activities.map(a=>({a,s:summarize([a],locations,progress,schedule)})),[activities,locations,progress,schedule]);
  const overall=summarize(activities,locations,progress,schedule);
  const active=activities.find(a=>a.id===selected);
  const scope=active?[active]:activities;
  const floors=locations.filter(l=>l.scope==="FLOOR");
  const floorNames=[...new Set(floors.map(l=>l.name))].sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
  const floorGroups=new Map<number,Location[]>();
  for(const l of locations){const group=floorGroups.get(l.floorId)||[];group.push(l);floorGroups.set(l.floorId,group);}
  const visibleTowers=towers.filter(t=>!tower||t===tower);
  const ordered=[...stats].sort((a,b)=>sort==="progress"?a.s.percent-b.s.percent:sort==="name"?a.a.name.localeCompare(b.a.name):a.a.sequence-b.a.sequence||a.a.id-b.a.id);
  const full=stats.filter(({s})=>s.count>0&&s.completed===s.count).length;
  const lag=stats.filter(({s})=>s.count>0).sort((a,b)=>a.s.percent-b.s.percent)[0];
  const count=(n:number)=>n.toLocaleString("en-IN");
  return <div className="ft-dashboard">
    <div className="ft-dash-heading"><div><h2>Finishing progress dashboard</h2><p>{visibleTowers.length} towers / blocks · {count(locations.filter(l=>l.scope==="UNIT").length)} units · Saved progress</p></div><label>Sort activities<select value={sort} onChange={e=>setSort(e.target.value)}><option value="sequence">Sequence</option><option value="progress">Lowest progress first</option><option value="name">Activity name</option></select></label></div>
    <section className="ft-dash-kpis" aria-label="Dashboard metrics">{[
      ["Overall progress",`${overall.percent}%`,`Weighted across ${activities.length} activities`],
      ["Completed task-units",count(overall.completed),`${count(overall.count)} applicable work items`],
      ["In progress",count(overall.wip),`${overall.count?Math.round(overall.wip/overall.count*100):0}% of work items`],
      ["On hold",count(overall.hold),`${count(overall.overdue)} overdue`],
      ["Activities fully complete",`${full} of ${activities.length}`,lag?`Lowest: ${lag.a.name} (${lag.s.percent}%)`:"No applicable activities"],
    ].map(([label,value,sub])=><div key={label}><span>{label}</span><strong>{value}</strong><small>{sub}</small></div>)}</section>
    <div className="ft-dash-columns"><section className="ft-dash-panel"><header><h2>Activity progress</h2><div className="ft-dash-legend">{[["Completed","done"],["WIP","wip"],["On hold","hold"],["NS","ns"]].map(([name,style])=><span key={style}><i className={`ft-mix-${style}`}/>{name}</span>)}</div></header><div className="ft-dash-table-wrap"><table className="ft-dash-table"><thead><tr><th>#</th><th>Activity</th><th>Category</th><th>Level</th><th>Status mix</th><th>Progress</th><th>Done / applicable</th></tr></thead><tbody>{ordered.map(({a,s},i)=><tr key={a.id} className={active?.id===a.id?"ft-dash-active":""}><td>{i+1}</td><td><button className="ft-text-button" aria-pressed={active?.id===a.id} onClick={()=>setSelected(active?.id===a.id?null:a.id)}>{a.name}</button></td><td>{a.category||"Uncategorized"}</td><td>{a.scope}</td><td><div className="ft-status-mix" title={`${s.completed} completed, ${s.wip} WIP, ${s.hold} on hold, ${s.ns} NS`}>{[[s.completed,"done"],[s.wip,"wip"],[s.hold,"hold"],[s.ns,"ns"]].map(([n,c])=><span key={c} className={`ft-mix-${c}`} style={{width:`${s.count?Number(n)/s.count*100:0}%`}}/>)}</div></td><td><strong>{s.percent}%</strong></td><td>{count(s.completed)} / {count(s.count)}</td></tr>)}</tbody></table>{!ordered.length&&<p className="ft-empty">No matching activities.</p>}</div></section>
    <div className="ft-dash-side"><section className="ft-dash-panel"><header><h2>Progress by tower</h2>{active&&<button className="ft-text-button" onClick={()=>setSelected(null)}>Clear activity</button>}</header><small className="ft-dash-sub">{active?.name||"All activities"}</small>{visibleTowers.map(t=>{const s=summarize(scope,locations.filter(l=>l.tower===t),progress,schedule);return <button key={t} className="ft-tower-bar" onClick={()=>onTower(t)}><span>{t}</span><progress value={s.percent} max={100}/><strong>{s.count?`${s.percent}%`:"-"}</strong></button>;})}</section>
    <section className="ft-dash-panel"><header><h2>Floor-by-tower progress</h2></header><small className="ft-dash-sub">{active?.name||"All activities"}</small><div className="ft-heat-scroll"><table className="ft-heat"><thead><tr><th>Floor</th>{visibleTowers.map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{floorNames.map(name=><tr key={name}><th>{name}</th>{visibleTowers.map(t=>{const f=floors.find(l=>l.tower===t&&l.name===name);const s=f?summarize(scope,floorGroups.get(f.id)||[],progress,schedule):null;return <td key={t}>{f&&s?.count?<button className={`ft-heat-${s.percent===100?"done":s.percent>=75?"high":s.percent>=40?"mid":s.percent>0?"low":"zero"}`} title={`${t} / ${name}: ${s.percent}% (${s.completed}/${s.count} completed)`} onClick={()=>onFloor(t,String(f.id))}>{s.percent}%</button>:<span>-</span>}</td>;})}</tr>)}</tbody></table></div></section></div></div>
  </div>;
}
