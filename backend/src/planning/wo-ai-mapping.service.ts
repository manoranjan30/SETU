import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { AiJobConfigService } from '../ai-insights/ai-job-config.service';
import { EpsNode } from '../eps/eps.entity';
import { Activity } from '../wbs/entities/activity.entity';
import { WbsNode } from '../wbs/entities/wbs.entity';
import { WorkOrderItem } from '../workdoc/entities/work-order-item.entity';
import { UserProjectAssignment, AssignmentStatus, ProjectScopeType } from '../projects/entities/user-project-assignment.entity';
import { User } from '../users/user.entity';
import { expandPermissions } from '../auth/permission-registry';
import { WoActivityPlan, MappingType, PlanningBasis } from './entities/wo-activity-plan.entity';
import { PlanningService } from './planning.service';
import { Candidate, LocationIdentity, MappingSource, locationCompatibility, shortlist, parseSuggestions, WO_MAPPING_SKILL } from './wo-ai-mapping.logic';

type Source = MappingSource & {allocated:number; mapped:number; locationId:number|null; workOrder:string; vendor:string; existing:{activityId:number;quantity:number}[]; unitConflict:boolean; eligible:boolean; reason:string;};
const compact=(s:unknown,max=300)=>String(s??'').replace(/\s+/g,' ').trim().slice(0,max);
const norm=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const round=(v:number)=>Math.round(v*1000)/1000;

@Injectable()
export class WoAiMappingService {
  private running=new Set<number>();
  constructor(private db:DataSource,private jobs:AiJobConfigService,private planning:PlanningService){}

  private async access(projectId:number,user:any,permission:string){
    if(user.isTempUser)throw new ForbiddenException('WO AI mapping is available to internal project teams only.');
    const project=await this.db.manager.findOneBy(EpsNode,{id:projectId,type:'PROJECT' as any});
    if(!project)throw new BadRequestException('Unknown project.');
    if(user.roles?.includes('Admin'))return;
    const assignment=await this.db.manager.findOne(UserProjectAssignment,{where:{project:{id:projectId},user:{id:user.id},status:AssignmentStatus.ACTIVE,scopeType:ProjectScopeType.FULL},relations:['roles','roles.permissions']});
    const account=await this.db.manager.findOne(User,{where:{id:user.id,isActive:true},relations:['permissions','roles','roles.permissions']});
    const codes=expandPermissions([...(account?.permissions||[]),...([...(account?.roles||[]),...(assignment?.roles||[])].flatMap(r=>r.permissions||[]))].map(p=>p.permissionCode));
    if(!assignment||!account||!codes.includes('PLANNING.MATRIX.UPDATE')||!codes.includes(permission))throw new ForbiddenException('Full project mapping permission is required.');
  }

  private async context(projectId:number,m:EntityManager=this.db.manager){
    const nodes:EpsNode[]=await m.query(`WITH RECURSIVE tree AS (SELECT id,name,type,"parentId" FROM eps_node WHERE id=$1 UNION ALL SELECT n.id,n.name,n.type,n."parentId" FROM eps_node n JOIN tree t ON n."parentId"=t.id) SELECT * FROM tree`,[projectId]);
    const byNode=new Map(nodes.map(n=>[n.id,n]));
    const ancestry=(id:number)=>{const out:EpsNode[]=[];const seen=new Set<number>();for(let n=byNode.get(id);n&&!seen.has(n.id);n=byNode.get(n.parentId)){seen.add(n.id);if(n.id!==projectId)out.unshift(n);}return out;};
    const location=(id:number|null):LocationIdentity=>{const path=(id?ancestry(id):[]).reverse();const tower=path.find(n=>n.type==='TOWER')||path.find(n=>n.type==='BLOCK');const floor=path.find(n=>n.type==='FLOOR');return {tower:tower?.name||null,floor:floor?.name||null,towerKey:tower?String(tower.id):null,floorKey:floor?String(floor.id):null};};
    const scopeIds=nodes.map(n=>n.id);
    const [wbs,activities,items,plans]=await Promise.all([
      m.findBy(WbsNode,{projectId:In(scopeIds)}),m.find(Activity,{where:{projectId:In(scopeIds),originVersionId:IsNull()},relations:['wbsNode']}),
      m.getRepository(WorkOrderItem).createQueryBuilder('i').leftJoinAndSelect('i.workOrder','wo').leftJoinAndSelect('wo.vendor','vendor').leftJoinAndSelect('i.boqItem','boq').leftJoinAndSelect('i.boqSubItem','sub').leftJoinAndSelect('i.measurementElement','measurement').where('wo.projectId=:projectId',{projectId}).andWhere('wo.status IN (:...statuses)',{statuses:['ACTIVE','IN_PROGRESS']}).getMany(),
      m.findBy(WoActivityPlan,{projectId:In(scopeIds)})]);
    const wbsMap=new Map(wbs.map(n=>[n.id,n]));const itemMap=new Map(items.map(i=>[i.id,i]));
    const pathFor=(id?:number)=>{const names:string[]=[];const seen=new Set<number>();for(let n=id?wbsMap.get(id):undefined;n&&!seen.has(n.id);n=n.parentId?wbsMap.get(n.parentId):undefined){seen.add(n.id);names.unshift(n.wbsName);}return names;};
    const matchNode=(segments:string[],types:string[],parentKey?:string|null)=>{const matches=nodes.filter(n=>types.includes(n.type)&&(!parentKey||ancestry(n.id).some(a=>String(a.id)===parentKey))&&segments.some(s=>norm(s)===norm(n.name)||(norm(n.name).length>2&&(' '+norm(s)+' ').includes(' '+norm(n.name)+' '))));return matches.length===1?matches[0]:null;};
    const candidates:Candidate[]=activities.filter(a=>!a.isMilestone&&a.activityType!=='MILESTONE').map(a=>{const parts=pathFor(a.wbsNode?.id);const tower=matchNode([...parts,a.activityName],['TOWER'])||matchNode([...parts,a.activityName],['BLOCK']);const floor=matchNode([...parts,a.activityName],['FLOOR'],tower?String(tower.id):null);const explicit=location(a.projectId);return {id:a.id,code:a.activityCode,name:a.activityName,path:parts.join(' / '),location:explicit.tower?explicit:location(tower?(floor?.id||tower.id):null)};});
    const byItem=new Map<number,WoActivityPlan[]>();for(const p of plans){const list=byItem.get(p.workOrderItemId)||[];list.push(p);byItem.set(p.workOrderItemId,list);}
    const sources:Source[]=items.filter(i=>i.nodeType==='MEASUREMENT').map(i=>{const names:string[]=[];const seen=new Set<number>();for(let x:WorkOrderItem|undefined=i;x&&!seen.has(x.id);x=x.parentWorkOrderItemId?itemMap.get(x.parentWorkOrderItemId):undefined){seen.add(x.id);names.unshift(x.description);}
      const rawId=i.measurementElement?.epsNodeId||i.boqItem?.epsNodeId||null;const locationId=rawId&&byNode.has(rawId)?rawId:null;
      const allocated=Number(i.allocatedQty||0),existing=(byItem.get(i.id)||[]).map(p=>({activityId:p.activityId,quantity:Number(p.plannedQuantity||0)})),mapped=round(existing.reduce((s,p)=>s+p.quantity,0));
      const unitConflict=!!i.measurementElement?.uom&&norm(i.uom)!==norm(i.measurementElement.uom);
      const reason=i.status==='CANCELLED'?'Cancelled item':!locationId?'Measurement EPS location missing':unitConflict?'Measurement unit conflicts with WO unit':!i.boqSubItemId||!(Number(i.rate)>0||Number(i.boqSubItem?.rate)>0)?'Missing BOQ sub-item or rate':allocated-mapped<=0?'No unallocated quantity':'';
      return {id:i.id,description:i.description,path:names.join(' / '),boq:[i.boqItem?.boqCode,i.boqItem?.description,i.boqSubItem?.description].filter(Boolean).join(' / '),measurement:[i.measurementElement?.elementName,i.measurementElement?.elementCategory,i.measurementElement?.elementType,i.measurementElement?.grid].filter(Boolean).join(' / '),location:location(locationId),locationId,allocated,mapped,remaining:round(Math.max(0,allocated-mapped)),uom:i.uom,workOrder:i.workOrder.woNumber,vendor:i.workOrder.vendor?.name||'',existing,unitConflict,eligible:!reason,reason};
    });
    return {sources,candidates,itemMap,activityById:new Map(activities.map(a=>[a.id,a]))};
  }

  async catalog(projectId:number,user:any){await this.access(projectId,user,'PLANNING.MATRIX.AI');const {sources,candidates}=await this.context(projectId);const limits=await this.jobs.get('WO_MAPPING');return {sources,candidates,limits};}

  async suggest(projectId:number,user:any,ids:number[]){
    await this.access(projectId,user,'PLANNING.MATRIX.AI');
    if(this.running.has(projectId))throw new BadRequestException('A mapping AI request is already running for this project.');
    this.running.add(projectId);
    try{
      const {provider,config,limits}=await this.jobs.provider('WO_MAPPING');
      if(config.provider==='openrouter'&&config.endpoint&&!/^https:\/\/openrouter\.ai\/api\/v1\/?$/.test(config.endpoint))throw new BadRequestException('WO mapping OpenRouter configuration must use the OpenRouter endpoint.');
      if(!Array.isArray(ids)||!ids.length||ids.length>limits.maxRows||new Set(ids).size!==ids.length||ids.some(id=>!Number.isInteger(id)))throw new BadRequestException(`Select 1-${limits.maxRows} distinct measurements.`);
      const {sources,candidates}=await this.context(projectId);const lookup=new Map(sources.map(s=>[s.id,s]));
      const rows=ids.map(id=>{const source=lookup.get(id);if(!source)throw new BadRequestException('A selected item is not in this project.');const choices=source.eligible?shortlist(source,candidates.filter(c=>!source.existing.some(p=>p.activityId===c.id)),limits.maxCandidates):[];return {source,choices,activityId:null as number|null,reason:source.reason||'No eligible AI match'};});
      const batch=rows.filter(r=>r.choices.length&&r.source.location.tower);
      const allowed=new Map(batch.map(r=>[r.source.id,new Set(r.choices.filter(c=>c.compatibility==='MATCH'&&!r.source.existing.some(p=>p.activityId===c.id)).map(c=>c.id))]));
      const prompt=JSON.stringify(batch.filter(r=>allowed.get(r.source.id)?.size).map(({source:s,choices})=>({id:s.id,description:compact(s.description),boq:compact(s.boq,400),measurement:compact(s.measurement),path:compact(s.path,400),location:[s.location.tower,s.location.floor],remaining:s.remaining,uom:s.uom,candidates:choices.filter(c=>allowed.get(s.id)?.has(c.id)).map(c=>[c.id,compact(c.name),compact(c.path,300),c.location.tower,c.location.floor])})));
      if(prompt.length+WO_MAPPING_SKILL.length>limits.maxInputChars)throw new BadRequestException('Input budget exceeded. Select fewer measurements.');
      if(!batch.length||![...allowed.values()].some(s=>s.size))return {rows,model:config.model,tokens:0,inputChars:0};
      let response;try{response=await provider.complete({systemPrompt:WO_MAPPING_SKILL,userPrompt:prompt,maxTokens:Math.min(config.maxTokens,limits.maxOutputTokens),temperature:0});}catch{throw new ServiceUnavailableException('AI provider failed. Check the configured model/key and retry; no mapping was saved.');}
      if(response.finishReason==='length')throw new ServiceUnavailableException('AI response truncated. Reduce selected measurements.');
      let parsed;try{parsed=parseSuggestions(response.text,allowed);}catch{throw new ServiceUnavailableException('AI returned invalid mapping JSON. No mapping was saved.');}
      for(const r of rows){const match=parsed.get(r.source.id);if(match){r.activityId=match.activityId;r.reason=match.reason;}}
      return {rows,model:response.modelUsed,tokens:response.tokensUsed,inputChars:prompt.length+WO_MAPPING_SKILL.length};
    }finally{this.running.delete(projectId);}
  }

  async confirm(projectId:number,user:any,rows:{workOrderItemId:number;activityId:number;quantity:number;expectedRemaining:number;reason?:string}[]){
    await this.access(projectId,user,'PLANNING.MATRIX.AI');
    if(!Array.isArray(rows)||!rows.length||rows.length>30||rows.some(r=>!r||!Number.isInteger(r.workOrderItemId)||!Number.isInteger(r.activityId)||!Number.isFinite(r.expectedRemaining))||new Set(rows.map(r=>r.workOrderItemId)).size!==rows.length)throw new BadRequestException('Confirm 1-30 unique measurements.');
    return this.db.transaction(async m=>{
      // Lock measurement rows in a stable order and re-read source facts before writing.
      await m.getRepository(WorkOrderItem).createQueryBuilder('i').where('i.id IN (:...ids)',{ids:rows.map(r=>r.workOrderItemId).sort((a,b)=>a-b)}).orderBy('i.id','ASC').setLock('pessimistic_write').getMany();
      const {sources,candidates,itemMap,activityById}=await this.context(projectId,m);const sourceById=new Map(sources.map(s=>[s.id,s])),candidateById=new Map(candidates.map(c=>[c.id,c]));
      const affected=new Set<number>();const saved:WoActivityPlan[]=[];
      for(const r of rows){const s=sourceById.get(r.workOrderItemId),a=candidateById.get(r.activityId),i=itemMap.get(r.workOrderItemId);
        if(!s||!a||!i||!s.eligible||locationCompatibility(s.location,a.location)==='CONFLICT'||!Number.isFinite(r.quantity)||r.quantity<=0||round(r.quantity)!==r.quantity||round(r.expectedRemaining)!==s.remaining||r.quantity>s.remaining)throw new BadRequestException(`Measurement ${r.workOrderItemId}: quantity, location or activity changed; reload and review.`);
        if(s.existing.some(p=>p.activityId===a.id))throw new BadRequestException('Existing activity link must be maintained in the manual mapper.');
        const compatibility=locationCompatibility(s.location,a.location);if(compatibility==='UNKNOWN'&&!compact(r.reason))throw new BadRequestException('Provide a reason for manually confirming an uncertain location.');
        const plan=m.create(WoActivityPlan,{projectId:activityById.get(a.id)!.projectId,activityId:a.id,workOrderItemId:i.id,workOrderId:i.workOrder.id,vendorId:i.workOrder.vendor?.id,boqItemId:i.boqItemId,boqSubItemId:i.boqSubItemId,measurementId:i.measurementElementId,executionEpsNodeId:s.locationId,plannedQuantity:r.quantity,planningBasis:PlanningBasis.INITIAL,mappingType:MappingType.DIRECT,mappingRules:{mappingMode:'AI_REVIEWED',reason:compact(r.reason,500),sourcePath:s.path,measurementLocation:s.location,activityPath:a.path,remainingBefore:s.remaining},createdBy:String(user.username||user.id)});
        saved.push(await m.save(plan));affected.add(a.id);
      }
      for(const id of affected)await this.planning.updateActivityFinancials(id,m);
      return {created:saved.length,ids:saved.map(p=>p.id)};
    });
  }
}
