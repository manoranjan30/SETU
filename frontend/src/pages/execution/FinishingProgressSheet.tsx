import { useMemo, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useSheetWindow } from "./useSheetWindow";
import { ArrowDownToLine, ArrowRightToLine, ClipboardPaste, Copy, FileText, Undo2, ListChecks } from "lucide-react";
import { displayDate } from "../../utils/display-date";
import { applies, key, locationKey, entryLabel, parseSheetValue, summarize, type Activity, type Location, type Progress, type Status } from "./finishing-model";

export type SheetDraft = { activityId: number; targetId: number; percent: number; status: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED"; remarks: string; revision: number; label: string; error?: string };
type Point = { row: number; col: number; roomId?: number };
type Range = { anchor: Point; end: Point };
type Props = {
  rows: Location[]; columns: Activity[]; progress: Map<string, Progress>;
  allLocations: Location[]; roomLocations: Location[];
  drafts: Record<string, SheetDraft>; editable: boolean; busy: boolean;
  onChange: (changes: Record<string, SheetDraft | null>) => void;
  onUndo: () => void; canUndo: boolean;
  onDetail: (a: Activity, l: Location) => void;
  treeLevel:string; onTreeLevel:(level:string)=>void;
};
const bounds = ({ anchor, end }: Range) => ({ top: Math.min(anchor.row, end.row), bottom: Math.max(anchor.row, end.row), left: Math.min(anchor.col, end.col), right: Math.max(anchor.col, end.col) });

export default function FinishingProgressSheet({ rows, columns, allLocations, roomLocations, progress, drafts, editable, busy, onChange, onUndo, canUndo, onDetail, treeLevel,onTreeLevel }: Props) {
  const roomsByUnit=useMemo(()=>{
  const roomsByUnit = new Map<number,Location[]>();
  for(const l of roomLocations){if(l.unitId==null)continue;const list=roomsByUnit.get(l.unitId)||[];list.push(l);roomsByUnit.set(l.unitId,list);}
    return roomsByUnit;
  },[roomLocations]);
  const floorGroups=useMemo(()=>{
    const groups=new Map<number,Location[]>();
    for(const l of allLocations){const list=groups.get(l.floorId)||[];list.push(l);groups.set(l.floorId,list);}
    return groups;
  },[allLocations]);
  const targets = (p:Point):Location[] => {
    const a=columns[p.col], l=rows[p.row];
    if(!a||!l)return [];
    if(applies(a,l))return [l];
    if(treeLevel==="floor"&&l.scope==="FLOOR")return (floorGroups.get(l.id)||[]).filter(t=>t.floorId===l.id&&applies(a,t));
    if(a.scope!=="ROOM"||l.scope!=="UNIT"||treeLevel==="room")return [];
    return (roomsByUnit.get(l.id)||[]).filter(room=>applies(a,room)&&(p.roomId==null||room.id===p.roomId));
  };
  const [range, setRange] = useState<Range>(()=>{const row=rows.findIndex((_,r)=>columns.some((_,c)=>targets({row:r,col:c}).length));const p={row:Math.max(0,row),col:Math.max(0,columns.findIndex((_,c)=>row>=0&&targets({row,col:c}).length))};return {anchor:p,end:p};});
  const [message, setMessage] = useState("");
  const [fillValue, setFillValue] = useState("");
  const [typing, setTyping] = useState<{ cell: Point; value: string } | null>(null);
  const dragging = useRef(false);
  const committed = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => { const up = () => { dragging.current = false; }; window.addEventListener("pointerup", up); return () => window.removeEventListener("pointerup", up); }, []);
  const selected = bounds(range);
  const get = (p: Point, location?:Location) => {
    const a = columns[p.col], l = location||targets(p)[0];
    if (!a || !l) return null;
    const id = key(a.id,l.id), saved = progress.get(id), draft = drafts[id];
    return { a,l,id,saved,draft,value: draft?.percent ?? saved?.percent ?? 0 };
  };
  const writable = (p: Point,location?:Location) => {
    const cell = get(p,location);
    return !!cell && editable && !busy && !cell.a.planningLinks?.[String(cell.l.id)] && !["VERIFIED","NOT_APPLICABLE","ON_HOLD"].includes(cell.saved?.status || "");
  };
  function focus(p: Point, extend = false) {
    const next = { row: Math.max(0, Math.min(rows.length - 1,p.row)), col: Math.max(0,Math.min(columns.length - 1,p.col)) };
    windowed.reveal(next.row);
    setRange((old) => ({ anchor: extend ? old.anchor : next, end: next }));
    grid.current?.querySelector<HTMLElement>(`[data-sheet-cell="${next.row}:${next.col}"]`)?.focus();
  }
  function apply(values: { point: Point; text: string }[]) {
    const changes: Record<string,SheetDraft|null> = {};
    let skipped = 0;
    for (const {point,text} of values) {
      if (!text.trim()) continue;
      const locations=targets(point);
      if(!locations.length){skipped++;continue;}
      let named:Record<string,string>|null=null;
      if(text.startsWith("ROOMS:")) {try{const parsed=JSON.parse(text.slice(6));if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||columns[point.col]?.scope!=="ROOM"){skipped++;continue;}named=parsed;}catch{skipped++;continue;}}
      for(const location of locations){
      const cell = get(point,location);
      if (!cell || !writable(point,location)) { skipped++; continue; }
      const roomKey=location.name.trim().toLowerCase();
      const value=named?(Object.hasOwn(named,roomKey)?named[roomKey]:null):text;
      if(value==null){skipped++;continue;}
      const percent = parseSheetValue(String(value),cell.a.entryMode);
      if (percent === null) { skipped++; continue; }
      const status = percent === 100 ? "COMPLETED" : percent === 0 ? "NOT_STARTED" : "IN_PROGRESS";
      // Retain the revision from the first edit, even after a refresh.
      const revision = cell.draft?.revision ?? cell.saved?.revision ?? 0;
      changes[cell.id] = percent === (cell.saved?.percent ?? 0) && status === (cell.saved?.status ?? "NOT_STARTED") && !cell.draft?.error ? null : {
        activityId:cell.a.id,targetId:cell.l.id,percent,status,revision,remarks:cell.saved?.remarks || "",label:`${cell.l.path} / ${cell.a.name}`
      };
      }
    }
    if (Object.keys(changes).length) onChange(changes);
    setMessage(skipped ? `${skipped} cell(s) skipped: protected, non-applicable, invalid for entry mode or outside this page.` : "");
  }
  const rectangle = () => {
    if(selected.top===selected.bottom&&selected.left===selected.right&&range.anchor.roomId!=null&&range.end.roomId!=null){
      const locations=targets({row:selected.top,col:selected.left});
      const start=locations.findIndex(l=>l.id===range.anchor.roomId),end=locations.findIndex(l=>l.id===range.end.roomId);
      if(start>=0&&end>=0)return locations.slice(Math.min(start,end),Math.max(start,end)+1).map(l=>({row:selected.top,col:selected.left,roomId:l.id}));
    }
    const points: Point[] = [];
    for (let r=selected.top;r<=selected.bottom;r++) for(let c=selected.left;c<=selected.right;c++) points.push({row:r,col:c});
    return points;
  };
  function paste(text:string) {
    if (!editable || busy) return;
    const data = text.replace(/\r\n/g,"\n").replace(/\r/g,"\n").replace(/\n$/,"").split("\n").map((r)=>r.split("\t"));
    if (data.length === 1 && data[0].length === 1) apply(rectangle().map(point=>({point,text:data[0][0]})));
    else apply(data.flatMap((row,r)=>row.map((value,c)=>({point:{row:selected.top+r,col:selected.left+c},text:value}))));
  }
  function cellText(p:Point) {
    const locations=targets(p);
    const textValue=(cell:NonNullable<ReturnType<typeof get>>)=>String(cell.a.entryMode==="STATUS"&&cell.value>0&&cell.value<100?50:cell.value);
    if(columns[p.col]?.scope==="ROOM"&&p.roomId==null&&locations.length&&rows[p.row]?.scope==="UNIT"){
      return "ROOMS:"+JSON.stringify(Object.fromEntries(locations.flatMap(l=>{const cell=get(p,l);return cell&&cell.saved?.status!=="NOT_APPLICABLE"?[[l.name.trim().toLowerCase(),textValue(cell)]]:[];})));
    }
    if(locations.length>1){const values=[...new Set(locations.map(l=>get(p,l)).filter((c):c is NonNullable<ReturnType<typeof get>>=>!!c&&c.saved?.status!=="NOT_APPLICABLE").map(textValue))];return values.length===1?values[0]:"";}
    const cell=get(p);return cell&&cell.saved?.status!=="NOT_APPLICABLE"?textValue(cell):"";
  }
  const copyText = () => {
    if(selected.top===selected.bottom&&selected.left===selected.right&&range.anchor.roomId!=null){
      const points=rectangle();
      if(points.length===1)return cellText(points[0]);
      return "ROOMS:"+JSON.stringify(Object.fromEntries(points.flatMap(p=>{const cell=get(p);return cell&&cell.saved?.status!=="NOT_APPLICABLE"?[[cell.l.name.trim().toLowerCase(),cellText(p)]]:[];})));
    }
    const lines:string[]=[];
    for(let r=selected.top;r<=selected.bottom;r++) {
      const cells:string[]=[];
      for(let c=selected.left;c<=selected.right;c++) {
        cells.push(cellText({row:r,col:c}));
      }
      lines.push(cells.join("\t"));
    }
    return lines.join("\n");
  };
  function fill(direction:"down"|"right") {
    apply(rectangle().filter(p=>direction==="down"?p.row>selected.top:p.col>selected.left).flatMap(point=>{
      const text=cellText(direction==="down"?{row:selected.top,col:point.col}:{row:point.row,col:selected.left});
      return text?[{point,text}]:[];
    }));
  }
  function keyboard(e:KeyboardEvent<HTMLElement>,p:Point) {
    if(e.ctrlKey&&e.key==="Enter"&&fillValue){e.preventDefault();apply(rectangle().map(point=>({point,text:fillValue})));return;}
    if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="z") { e.preventDefault(); if(canUndo&&!busy) onUndo(); return; }
    if ((e.ctrlKey||e.metaKey) && ["d","r"].includes(e.key.toLowerCase())) { e.preventDefault(); if(editable&&!busy) fill(e.key.toLowerCase()==="d"?"down":"right"); return; }
    const move:Record<string,Point>={ArrowUp:{row:p.row-1,col:p.col},ArrowDown:{row:p.row+1,col:p.col},ArrowLeft:{row:p.row,col:p.col-1},ArrowRight:{row:p.row,col:p.col+1}};
    if(move[e.key]) {
      e.preventDefault();
      if(p.roomId!=null&&(e.key==="ArrowDown"||e.key==="ArrowUp")){
        const rooms=targets({row:p.row,col:p.col}), idx=rooms.findIndex(l=>l.id===p.roomId)+(e.key==="ArrowDown"?1:-1);
        if(rooms[idx]){const next={row:p.row,col:p.col,roomId:rooms[idx].id};setRange(old=>({anchor:e.shiftKey?old.anchor:next,end:next}));grid.current?.querySelector<HTMLElement>(`[data-sheet-room="${next.row}:${next.col}:${next.roomId}"]`)?.focus();return;}
      }
      focus(move[e.key],e.shiftKey);
    }
    else if(e.key==="Tab" && (e.shiftKey ? p.row>0||p.col>0 : p.row<rows.length-1||p.col<columns.length-1)) {
      e.preventDefault();
      focus(e.shiftKey ? (p.col>0?{row:p.row,col:p.col-1}:{row:p.row-1,col:columns.length-1}) : (p.col<columns.length-1?{row:p.row,col:p.col+1}:{row:p.row+1,col:0}));
    }
    else if(e.key==="Enter" || e.key==="F2") { e.preventDefault(); const cell=get(p); if(cell&&!busy&&(p.roomId!=null||targets(p).length===1)) onDetail(cell.a,cell.l); }
    else if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&/^\d$/.test(e.key)&&writable(p)) {
      e.preventDefault();
      const target=p.roomId==null&&columns[p.col]?.scope==="ROOM"&&rows[p.row]?.scope==="UNIT"?targets(p)[0]:undefined;
      if(target){const next={...p,roomId:target.id};committed.current=false;setTyping({cell:next,value:e.key});}
      else{committed.current=false;setTyping({cell:p,value:e.key});}
    }
  }
  const windowed=useSheetWindow(grid,rows,columns.length+2,treeLevel==="unit"?150:76);
  const preview=useMemo(()=>{
  const preview = new Map(progress);
  for(const [id,d] of Object.entries(drafts)) preview.set(id,{...progress.get(id),...d,updatedAt:progress.get(id)?.updatedAt||"",updatedByName:progress.get(id)?.updatedByName||""});
    return preview;
  },[progress,drafts]);
  const totals=useMemo(()=>rows.map(l=>summarize(columns,l.scope==="FLOOR"?floorGroups.get(l.id)||[]:l.scope==="UNIT"?[l,...(roomsByUnit.get(l.id)||[])]:[l],preview).percent),[rows,columns,floorGroups,roomsByUnit,preview]);
  const selectedPoints=rectangle();
  const selectedHasStatus=selectedPoints.some(p=>get(p)?.a.entryMode==="STATUS");
  const selectedCount=selectedPoints.reduce((count,p)=>count+targets(p).length,0);
  const detailPoint=selectedPoints.length===1&&targets(range.anchor).length===1?range.anchor:null;
  const shortName=(name:string)=>{
    const normalized=name.trim().replace(/\s+/g," ");
    const short=normalized.replace(/\bmaster bedroom\b/gi,"MBR").replace(/\bbedroom\b/gi,"BR").replace(/\bbathroom\b/gi,"Bath").replace(/\btoilet\b/gi,"WC").replace(/\bkitchen\b/gi,"Kit").replace(/\bliving(?: room)?\b/gi,"Liv").replace(/\bdining(?: room)?\b/gi,"Din").replace(/\bbalcony\b/gi,"Bal").replace(/\butility\b/gi,"Util");
    return short.length>12?short.slice(0,11)+"…":short;
  };
  return <div className="ft-sheet">
    <div className="ft-sheet-toolbar" role="toolbar" aria-label="Progress sheet">
      <button title="Copy selected percentages" onClick={()=>{if(!navigator.clipboard){setMessage("Select a cell and use Ctrl+C.");return;}navigator.clipboard.writeText(copyText()).catch(()=>setMessage("Clipboard unavailable. Select a cell and use Ctrl+C."));}}><Copy size={15}/> Copy</button>
      <button title="Paste Excel percentages" disabled={!editable||busy} onClick={()=>{if(!navigator.clipboard){setMessage("Select a cell and paste using Ctrl+V.");return;}navigator.clipboard.readText().then(paste).catch(()=>setMessage("Select a cell and paste using Ctrl+V."));}}><ClipboardPaste size={15}/> Paste</button>
      <select className="ft-status-bulk" aria-label="Tree level" value={treeLevel} onChange={e=>onTreeLevel(e.target.value)}><option value="floor">Floors</option><option value="unit">Units (rooms in cells)</option><option value="room">Rooms expanded</option></select>
      <button disabled={!editable||busy||selected.top===selected.bottom} title="Fill down (Ctrl+D)" onClick={()=>fill("down")}><ArrowDownToLine size={15}/> Fill down</button>
      <button disabled={!editable||busy||selected.left===selected.right} title="Fill right (Ctrl+R)" onClick={()=>fill("right")}><ArrowRightToLine size={15}/> Fill right</button>
      <button title="Undo last sheet edit" disabled={!canUndo||busy} onClick={onUndo}><Undo2 size={15}/> Undo</button>
      <button title="Open selected entry details" disabled={busy||!detailPoint} onClick={()=>{const cell=detailPoint&&get(detailPoint);if(cell)onDetail(cell.a,cell.l);}}><FileText size={15}/> Details</button>
      <form className="ft-sheet-apply" onSubmit={e=>{e.preventDefault();apply(rectangle().map(point=>({point,text:fillValue})));}}>
        <input aria-label="Percentage for selected cells" placeholder="%" type="number" min={0} max={100} step={1} value={fillValue} onKeyDown={e=>{if(e.ctrlKey&&e.key==="Enter"){e.preventDefault();apply(rectangle().map(point=>({point,text:fillValue})));}}} disabled={!editable||busy} onChange={e=>setFillValue(e.target.value)}/>
        <button disabled={!editable||busy||!fillValue}>Apply</button>
      </form>
      {selectedHasStatus && <select aria-label="Apply status to selected cells" className="ft-status-bulk" value="" disabled={!editable||busy} onChange={e=>{if(e.target.value!=="")apply(rectangle().filter(p=>get(p)?.a.entryMode==="STATUS").map(point=>({point,text:e.target.value})));}}><option value="">Set status...</option><option value="0">Not started (0%)</option><option value="50">WIP (50%)</option><option value="100">Completed (100%)</option></select>}
      <span className="ft-sheet-selection">{selectedCount} selected</span>
    </div>
    {message && <p role="status" className="ft-sheet-notice">{message}</p>}
    <div ref={grid} className="ft-table-wrap ft-sheet-grid" onCopy={e=>{if(typing)return;e.preventDefault();e.clipboardData.setData("text/plain",copyText());}} onPaste={e=>{if(typing)return;e.preventDefault();paste(e.clipboardData.getData("text/plain"));}}>
      <table className="ft-matrix"><thead><tr><th>Location</th>{columns.map(a=><th key={a.id}>{a.name}<small>{a.scope} · {a.entryMode==="STATUS"?"Status":"%"}</small><small>{displayDate(a.plannedFinish)}</small></th>)}<th>Overall</th></tr></thead>
      <tbody>{windowed.above}{windowed.visible.map((l,index)=>{const r=windowed.first+index;return <tr data-location={locationKey(l)} key={locationKey(l)} className={`ft-row-${l.scope.toLowerCase()}`}><th><div className="ft-location-label ft-flat-location" title={l.path}><div><strong>{l.name}</strong><small>{l.scope==="FLOOR"?l.tower:l.path.split(" / ").slice(0,-1).join(" / ")}</small></div></div></th>{columns.map((a,c)=>{
        const p={row:r,col:c}, cell=get(p), v=cell?.draft||cell?.saved;
        const aggregate=treeLevel==="floor"&&l.scope==="FLOOR"&&a.scope!=="FLOOR";
        const active=r>=selected.top&&r<=selected.bottom&&c>=selected.left&&c<=selected.right;
        const editing=typing?.cell.row===r&&typing?.cell.col===c&&typing.cell.roomId==null;
        if (!cell) return <td key={a.id} className="ft-inapplicable" data-sheet-cell={`${r}:${c}`} tabIndex={-1} aria-label="Not applicable" onPointerEnter={()=>{if(dragging.current)setRange(old=>({...old,end:p}));}} onKeyDown={e=>keyboard(e,p)} />;
        if(aggregate){const list=targets(p);const stats=summarize([a],list,preview);return <td key={a.id} className={active?"ft-sheet-selected":""}><button className="ft-cell ft-rollup" data-sheet-cell={`${r}:${c}`} onClick={e=>setRange(old=>({anchor:e.shiftKey?old.anchor:p,end:p}))} onKeyDown={e=>keyboard(e,p)}><strong>{stats.percent}%</strong><small>{stats.count} applicable</small></button></td>;}
        if(a.scope==="ROOM"&&l.scope==="UNIT"){
          const rooms=targets(p);
          const selectedRooms=active?range.anchor.roomId!=null&&selected.top===selected.bottom&&selected.left===selected.right?selectedPoints.map(t=>t.roomId):rooms.map(room=>room.id):[];
          return <td key={a.id} className={`ft-room-cell${active?" ft-room-cell-selected":""}`} tabIndex={range.end.row===r&&range.end.col===c&&range.end.roomId==null?0:-1} data-sheet-cell={`${r}:${c}`}
            aria-label={`${l.path}, ${a.name}, ${rooms.length} rooms`} onKeyDown={e=>{if(e.target===e.currentTarget)keyboard(e,p);}}
            onPointerEnter={()=>{if(dragging.current)setRange(old=>({...old,end:p}));}}
            onPointerDown={e=>{if(e.target===e.currentTarget&&e.button===0){dragging.current=true;setRange(old=>({anchor:e.shiftKey?old.anchor:p,end:p}));}}}>
            <div className="ft-room-group">
              {rooms.length>1&&<button type="button" className="ft-room-group-select" title="Select all rooms in this activity cell" aria-label={`Select all rooms: ${l.path}, ${a.name}`} onClick={e=>{setRange(old=>({anchor:e.shiftKey?old.anchor:p,end:p}));}}><ListChecks size={12}/>{rooms.length} rooms</button>}
              {rooms.map(room=>{
                const rp={...p,roomId:room.id}, item=get(rp)!;
                const value: {status:Status}|undefined=item.draft??item.saved;
                const isEditing=typing?.cell.row===r&&typing?.cell.col===c&&typing.cell.roomId===room.id;
                const label=`${room.path}, ${a.name}`;
                const inlineStatus=a.entryMode==="STATUS"&&writable(rp)&&!isEditing;
                return <div key={room.id} className={`ft-room-entry${inlineStatus?" ft-room-inline-status":""} ft-${value?.status||"NOT_STARTED"}${selectedRooms.includes(room.id)?" ft-room-selected":""}${item.draft?" ft-sheet-dirty":""}${item.draft?.error?" ft-sheet-failed":""}`} title={item.draft?.error||room.name}>
                  {!inlineStatus&&<span className="ft-room-abbr" title={room.name}>{shortName(room.name)}</span>}
                  {isEditing?<input aria-label={`Progress percentage: ${label}`} className="ft-room-number" autoFocus inputMode="numeric" value={typing.value}
                    onChange={e=>setTyping({...typing,value:e.target.value})}
                    onBlur={()=>{if(!committed.current){committed.current=true;apply([{point:rp,text:typing.value}]);setTyping(null);}}}
                    onKeyDown={e=>{if(e.key==="Escape"||e.key==="Enter"||e.key==="Tab"){e.preventDefault();committed.current=true;if(e.key!=="Escape")apply((e.ctrlKey?rectangle():[rp]).map(point=>({point,text:typing.value})));setTyping(null);queueMicrotask(()=>grid.current?.querySelector<HTMLElement>(`[data-sheet-room="${r}:${c}:${room.id}"]`)?.focus());}}}/>:<>
                  <button type="button" className="ft-room-value" data-sheet-room={`${r}:${c}:${room.id}`} tabIndex={0}
                    aria-label={`${label}, ${entryLabel(a,value?.status||"NOT_STARTED")}, ${item.value}%`}
                    onPointerDown={e=>{e.stopPropagation();if(e.button!==0)return;dragging.current=true;setRange(old=>({anchor:e.shiftKey?old.anchor:rp,end:rp}));}}
                    onPointerEnter={()=>{if(dragging.current)setRange(old=>({...old,end:rp}));}} onKeyDown={e=>keyboard(e,rp)}
                    onClick={()=>{if(range.anchor.roomId===range.end.roomId)setRange({anchor:rp,end:rp});}}
                    onDoubleClick={()=>{if(!busy)onDetail(a,room);}}
                    title={`${room.name} · ${entryLabel(a,value?.status||"NOT_STARTED")} · ${item.value}%`}>
                    {inlineStatus?<span className="ft-room-abbr" title={room.name}>{shortName(room.name)}</span>:value?.status==="NOT_APPLICABLE"?"N/A":a.entryMode==="STATUS"?entryLabel(a,value?.status||"NOT_STARTED"):`${item.value}%`}
                  </button>
                  {a.entryMode==="STATUS"&&writable(rp)&&<select className="ft-room-status" title={`Set ${room.name} status (${item.value}% saved)`} aria-label={`Set status: ${label}`} value={[0,50,100].includes(item.value)?String(item.value):""} onChange={e=>{apply((selectedCount>1&&active?rectangle():[rp]).map(point=>({point,text:e.target.value})));}}><option value="" disabled>WIP ({item.value}%)</option><option value="0">NS</option><option value="50">WIP</option><option value="100">Completed</option></select>}
                  </>}
                </div>;
              })}
            </div>
          </td>;
        }
        return <td key={a.id} className={active?"ft-sheet-selected":""}>
          {editing ? <input className="ft-sheet-input" aria-label="Progress percentage" inputMode="numeric" autoFocus value={typing.value} onChange={e=>setTyping({...typing,value:e.target.value})} onBlur={()=>{if(typing&&!committed.current){committed.current=true;apply([{point:p,text:typing.value}]);setTyping(null);}}} onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();committed.current=true;setTyping(null);queueMicrotask(()=>focus(p));}else if(e.key==="Enter"||e.key==="Tab"){e.preventDefault();committed.current=true;apply((e.ctrlKey?rectangle():[p]).map(point=>({point,text:typing.value})));setTyping(null);queueMicrotask(()=>focus(e.key==="Enter"?{row:r+1,col:c}:{row:r,col:c+(e.shiftKey?-1:1)}));}}}/> :
          <div className="ft-sheet-cell-wrap"><button type="button" data-sheet-cell={`${r}:${c}`} tabIndex={range.end.row===r&&range.end.col===c?0:-1} className={`ft-cell ft-${v?.status||"NOT_STARTED"}${cell.draft?" ft-sheet-dirty":""}${cell.draft?.error?" ft-sheet-failed":""}`} aria-label={`${l.path}, ${a.name}, ${entryLabel(a,v?.status||"NOT_STARTED")}, ${cell.value}%`} title={cell.draft?.error||"Double-click for details"}
            onPointerDown={e=>{if(e.button!==0)return;dragging.current=true;setRange(old=>({anchor:e.shiftKey?old.anchor:p,end:p}));}}
            onPointerEnter={()=>{if(dragging.current)setRange(old=>({...old,end:p}));}}
            onClick={()=>{if(!dragging.current&&range.anchor.row===range.end.row&&range.anchor.col===range.end.col) setRange({anchor:p,end:p});}}
            onKeyDown={e=>keyboard(e,p)} onDoubleClick={()=>{if(cell&&!busy)onDetail(a,l);}}>
            <strong>{v?.status==="NOT_APPLICABLE"?"N/A":a.entryMode==="STATUS"?(v?.status==null||v.status==="NOT_STARTED"?"NS":entryLabel(a,v.status)):`${cell.value}%`}</strong><small>{cell.draft?.error?"Save failed":cell.draft?"Unsaved":a.entryMode==="STATUS"?`${cell.value}%`:entryLabel(a,v?.status||"NOT_STARTED")}</small>
          </button>{cell&&a.entryMode==="STATUS"&&writable(p)&&<select className="ft-cell-status" aria-label={`Set status: ${l.path}, ${a.name}`} value={[0,50,100].includes(cell.value)?String(cell.value):""} onPointerDown={e=>e.stopPropagation()} onChange={e=>{apply((selectedCount>1&&active?rectangle():[p]).map(point=>({point,text:e.target.value})));}}><option value="" disabled>WIP ({cell.value}%)</option><option value="0">NS</option><option value="50">WIP</option><option value="100">Completed</option></select>}</div>}
        </td>;
      })}<td><strong>{totals[r]}%</strong></td></tr>;})}{windowed.below}</tbody></table>
    </div>
  </div>;
}
