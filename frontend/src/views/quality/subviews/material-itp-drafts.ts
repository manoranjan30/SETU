import type { QualityMaterialItpCheckpoint as Check } from "../../../types/quality";

export const frequencies = {
  EACH_LOAD:"Each delivery", EACH_LOT:"Each lot (per receipt)", LOT:"Shared lot",
  BATCH:"Shared batch", SOURCE_DAY:"Daily per source", SOURCE_WEEK:"Weekly per source",
  SOURCE:"Per source", SOURCE_MONTHS:"Months per source", BRAND_MONTHS:"Months per brand",
  MANUAL:"Manual / review per receipt",
};

export function materialDrafts() {
  const drafts: {materialName:string;materialCode:string;itpNo:string;revNo:string;title:string;description:string;checkpoints:Check[]}[]=[];
  function plan(name:string,number:string,rev="01") {
    const checkpoints:Check[]=[];
    const itpNo="ITP-MAT-QA-"+number;
    drafts.push({materialName:name,materialCode:"",itpNo,revNo:rev,title:"Inspection and testing plan: "+name,
      description:"Draft from supplied material ITP. Confirm source rules and project roles before submission.",checkpoints});
    return (characteristic:string,rule:string,frequencyType:string,verifyingDocument:string,spec:string,unit="",grades:string[]=[],source=itpNo+" p.1 Rev "+rev,actions="T/R · R/H")=>{
      const limit=/^(min|max) (\d+(?:\.\d+)?)$/i.exec(rule);
      const criteria:Record<string,unknown>={rule};
      if(limit) criteria[limit[1].toLowerCase()]=Number(limit[2]);
      checkpoints.push({sequence:checkpoints.length+1,characteristic,section:source,frequencyType,
        frequencyValue:frequencyType.endsWith("MONTHS")?(name==="Water"?3:6):undefined,
        verifyingDocument,testSpecification:spec,unit,applicableGrades:grades,acceptanceCriteria:criteria,
        contractorAction:actions.split(" · ")[0],pmcAction:actions.split(" · ")[1],
        inspectionCategory:{needsReview:true,source,escalateHours:24},isMandatory:true,
        requiresDocument:verifyingDocument!=="Visual",requiresLabReport:verifyingDocument==="ELR",
        requiresNumericResult:!!limit,dueOffsetHours:0,expiryWindowDays:1});
    };
  }
  const cement=plan("Cement","01");
  const cSpec="IS 269:2015";
  cement("Brand and grade","Approved brand","EACH_LOAD","Delivery challan",cSpec);
  cement("Manufacture date and packing week","Verify certificate","EACH_LOAD","MTC",cSpec);
  cement("Cement age","Maximum three months from packing","EACH_LOAD","MTC",cSpec);
  const grades=["OPC 33","OPC 43","OPC 43S","OPC 53","OPC 53S"];
  const checks:[string,string,string,number[]][]=[
    ["Fineness","m2/kg","min",[225,225,370,225,370]],["Le Chatelier soundness","mm","max",[10,10,5,10,5]],
    ["Autoclave expansion","%","max",[.8,.8,.8,.8,.8]],["Initial setting","min","min",[30,30,60,30,60]],
    ["Final setting","min","max",[600,600,600,600,600]],["Strength 72 h","MPa","min",[16,23,23,27,27]],
    ["Strength 168 h","MPa","min",[22,33,37.5,37,37.5]],["Strength 672 h","MPa","min",[33,43,43,53,53]],
    ["Strength upper limit","MPa","max",[48,58]],["Alumina / iron oxide","ratio","min",[.66,.66,.66,.66,.66]],
    ["Insoluble residue","%","max",[5,5,2,5,2]],["Magnesia","%","max",[6,6,5,6,5]],
    ["SO3","%","max",[3.5,3.5,3.5,3.5,3.5]],["Loss on ignition","%","max",[5,5,4,4,4]],["Chloride","%","max",[.1,.1,.1,.1,.1]]];
  for(const [doc,freq] of [["MTC","EACH_LOAD"],["ELR","BRAND_MONTHS"]]){
    checks.forEach(([name,unit,op,limits])=>limits.forEach((n,i)=>cement(name,op+" "+n,freq,doc,cSpec,unit,[grades[i]])));
    grades.forEach((g,i)=>cement("Lime saturation ratio",[2,4].includes(i)?"0.80–1.02":"0.66–1.02",freq,doc,cSpec,"ratio",[g]));
  }
  const steel=plan("Rebar","02A–D","Mixed");
  const rebar=[[415,485,10,14.5,.06,.06,.11],[500,545,8,12,.055,.055,.105],[550,585,6,10,.055,.05,.1],[600,660,6,10,.04,.04,.075]];
  rebar.forEach(([yieldMPa,tensile,ratio,elong,s,p,total],i)=>{
    const source="ITP-MAT-QA-02"+"ABCD"[i]+" p."+(i+1)+" Rev "+(i<2?"01":"00");
    const grade=["Fe "+yieldMPa], spec="IS 1786-2008";
    const row=(name:string,rule:string,unit:string,doc="MTC/ELR")=>steel(name,rule,doc==="MTC/ELR"?"MANUAL":"EACH_LOAD",doc,spec,unit,grade,source);
    row("Brand","Approved brand","","Delivery challan");row("Grade","As per PO","","MTC");
    row("Rolling margin",spec,"","ILR");row("Rust","No rust","","Visual");
    row("0.2% proof / yield stress","min "+yieldMPa,"MPa");
    row("Tensile strength","At least "+ratio+"% above yield and at least "+tensile,"MPa");
    row("Elongation","min "+elong,"%");row("Bend and rebend",spec,"degrees");
    [["Carbon",.3],["Sulphur",s],["Phosphorus",p],["Sulphur + phosphorus",total]].forEach(([name,n])=>row(String(name),"max "+n,"%"));
  });
  drafts[1].description+=" Confirm page 4 grade (header Fe 500, yield 600 MPa). MTC per consignment; ELR per diameter, supplier and brand. Below 100 t: 25/35/45 t; above 100 t: 40/45/50 t for <10, 10–16, >16 mm respectively. Confirm 100 t boundary and sample counts.";
  const ggbs=plan("GGBS","04");
  ggbs("Brand and grade","PO and specification","EACH_LOAD","Delivery challan","IS 16714:2018");
  ggbs("Manufacture date and week","Verify certificate","EACH_LOAD","MTC","IS 16714:2018");
  const admixture=plan("Admixture","05");
  admixture("Brand and type","Approved mix design","EACH_LOAD","Delivery note","IS 9103-1999");
  for(const [doc,freq] of [["MTC","EACH_LOAD"],["ELR","SOURCE_MONTHS"]]){
    ["Moisture","Glass content","Fineness","Slag activity 7 days","Slag activity 28 days","MnO","MgO","Sulphide sulphur","Sulphate","Insoluble residue","Chloride","Loss on ignition","Chemical ratio viii","Chemical ratio ix","Chemical ratio x"].forEach((name,i)=>ggbs(name,["max 1","min 85","min 320","min 60","min 75","max 5.5","max 17","max 2","max 3","max 3","max 0.1","max 3","min 1","min 1","min 1.5"][i],freq,doc,"IS 16714:2018",i===2?"m3/kg":i>=12?"ratio":"%"));
    ["Dry material","Ash","Relative density","Chloride iron","pH"].forEach((name,i)=>admixture(name,["Within 3% of stated value","Within 1% of stated value","Within 0.02 of stated value","Within 10% or 0.2%, whichever greater","min 6"][i],doc==="MTC"?"BATCH":freq,doc,"IS 9103-1999 Table 2",i===2||i===4?"":"%"));
  }
  admixture("Marsh cone compatibility","Compatible with cement brand","SOURCE_MONTHS","ELR","IS 9103-1999");
  const water=plan("Water","06");
  ["Organic","Inorganic","Sulphates","Chlorides","Suspended matter","NaOH 0.02 N per 100 ml","H2SO4 0.02 N per 100 ml","pH"].forEach((name,i)=>water(name,["max 200","max 3000","max 400","PCC 2000 / RCC 500","max 2000","max 5","max 25","min 6"][i],"SOURCE_MONTHS","ELR","IS 456-2000 / IS 3025-1983",i<5?"mg/l":i<7?"ml":""));
  const coarse=plan("Coarse aggregate","07"), fine=plan("Fine aggregate","08");
  const spec="IS 383-2016";
  coarse("Size","As per PO","LOT","Visual",spec);
  ["Grading","Flakiness and elongation","Moisture","Water absorption","Specific gravity","Crushing value","Impact value","Los Angeles abrasion","Alkali reactivity and petrography"].forEach((name,i)=>coarse(name,["Table 7","max 40","Confirm limit","Confirm limit","Confirm limit","Wearing 30% / other 45%","Wearing 30% / other 45%","Wearing 30% / other 50%","IS 2386 part 7"][i],i<4?i%2?"SOURCE_WEEK":"SOURCE_DAY":"SOURCE",i<4?"ILR/ELR":"ELR",i===8?"IS 4926-2003":spec));
  ["Grading","Moisture","Water absorption","Specific gravity","Finer than 75 micron","Deleterious materials","Total alkali","Total sulphate","Acid soluble chloride"].forEach((name,i)=>fine(name,["Table 9","Confirm limit","M-sand max 5%","M-sand 2.1–3.2","Crushed sand max 15%","Table 2","max 0.3","max 0.5","max 0.04"][i],[0,1,4].includes(i)?"SOURCE_DAY":i===2?"SOURCE_WEEK":"SOURCE",i<5?"ILR/ELR":"ELR",spec,i>4?"%":""));
  const concrete=plan("Concrete","15","0");
  ["Grade","Ingredients and density","Ingredient tolerances","Slump","Flow","V funnel","L-box","J ring","Sampling and cube casting","Compressive strength 7 days","Compressive strength 28 days"].forEach((name,i)=>concrete(name,["Approved mix","Approved mix","Cement, minerals ±2%; aggregates, water and admixture ±3%","Approved mix","450 mm at 3 h and approved trial mix","9–25 s or approved trial mix","0.8–1 or approved trial mix","10 mm or approved trial mix","IS 456: sets by volume","65% of design strength","100% of design strength"][i],i<5?"EACH_LOAD":"MANUAL",i<3?"Batch report":i<5?"ILR and pour card":i<8?"Trial mix data":"ILR",i<3?"IS 456 / IS 4926":i<8?"IS 1199 / EFNARC":"IS 456 / IS 516"));
  for(const c of drafts.at(-1)!.checkpoints.slice(-2)) c.dueOffsetHours=c.characteristic.includes("7 days")?168:672;
  return drafts.map(d=>({...d,defaultUom:d.materialName==="Concrete"?"m³":d.materialName==="Water"||d.materialName==="Admixture"?"L":"MT",
    alternateUoms:d.materialName==="Cement"?"kg, bags":d.materialName==="Water"?"m³":d.materialName==="Concrete"?"":"kg"}));
}
