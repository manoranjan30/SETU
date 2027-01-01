import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { locationKey, type Location } from "./finishing-model";

export function useSheetWindow(grid:RefObject<HTMLDivElement|null>, rows:Location[], columns:number, estimate:number) {
  const heights=useRef(new Map<string,number>());
  const [viewport,setViewport]=useState({top:0,height:600});
  const [version,measure]=useState(0);
  const offsets=useMemo(()=>{
    const values=[0];
    for(const row of rows)values.push(values.at(-1)!+(heights.current.get(locationKey(row))||estimate));
    return values;
  },[rows,estimate,version]);
  const start=offsets.findIndex(y=>y>=viewport.top);
  const first=Math.max(0,(start<0?rows.length:start)-5);
  const last=offsets.findIndex(y=>y>=viewport.top+viewport.height);
  const end=last<0?rows.length:Math.min(rows.length,last+5);
  useLayoutEffect(()=>{
    const node=grid.current;
    if(!node)return;
    const read=()=>setViewport(old=>old.top===node.scrollTop&&old.height===node.clientHeight?old:{top:node.scrollTop,height:node.clientHeight});
    const observer=new ResizeObserver(read);
    observer.observe(node);
    read();
    node.addEventListener("scroll",read,{passive:true});
    return ()=>{observer.disconnect();node.removeEventListener("scroll",read);};
  },[grid]);
  useLayoutEffect(()=>{
    const node=grid.current;
    if(!node)return;
    const observer=new ResizeObserver(entries=>{
      let changed=false;
      for(const entry of entries){
        const id=entry.target.getAttribute("data-location");
        const height=entry.target.getBoundingClientRect().height;
        if(id&&height&&heights.current.get(id)!==height){heights.current.set(id,height);changed=true;}
      }
      if(changed)measure(v=>v+1);
    });
    node.querySelectorAll("tr[data-location]").forEach(row=>observer.observe(row));
    return ()=>observer.disconnect();
  },[grid,first,end,rows,columns]);
  function reveal(row:number){
    const node=grid.current;
    if(!node||row>=first&&row<end)return;
    node.scrollTop=offsets[row]||0;
    flushSync(()=>setViewport({top:node.scrollTop,height:node.clientHeight}));
  }
  const spacer=(height:number)=>height>0?<tr aria-hidden="true"><td colSpan={columns} style={{height,padding:0,border:0}}/></tr>:null;
  return {first,visible:rows.slice(first,end),above:spacer(offsets[first]),below:spacer(offsets[rows.length]-offsets[end]),reveal};
}
