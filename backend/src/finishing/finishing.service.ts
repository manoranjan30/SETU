import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { DataSource, EntityManager, In } from 'typeorm';
import { EpsNode, EpsNodeType } from '../eps/eps.entity';
import { QualityFloorStructure } from '../quality/entities/quality-floor-structure.entity';
import { WorkOrder } from '../workdoc/entities/work-order.entity';
import { Activity } from '../wbs/entities/activity.entity';
import { User } from '../users/user.entity';
import { ProjectAssignmentService } from '../projects/project-assignment.service';
import { expandPermissions } from '../auth/permission-registry';
import { FinishingActivity, FinishingProgress, FinishingProgressHistory, FinishingTargetSchedule, FinishingScheduleHistory } from './finishing.entity';
import { SaveFinishingActivityDto, SaveFinishingProgressDto, SaveFinishingScheduleDto } from './finishing.dto';
import { applies, assertAcyclic, dependencyLocations, FinishingLocation, progressValue } from './finishing.logic';
import { registerExcel, registerPdf, type RegisterSnapshot } from '../common/project-register-reports.service';

@Injectable()
export class FinishingService {
  constructor(private db: DataSource, private assignments: ProjectAssignmentService, @Optional() private readonly cache?: RedisCacheService) {}

  private admin(user: any) { return !user.isTempUser && user.roles?.includes('Admin'); }

  private async context(projectId: number, user: any, permission: string) {
    const project = await this.db.manager.findOneBy(EpsNode, { id: projectId, type: EpsNodeType.PROJECT });
    if (!project) throw new NotFoundException('Project not found.');
    const nodes: EpsNode[] = await this.db.query(`
      WITH RECURSIVE tree AS (
        SELECT id, name, type, "parentId", "order" FROM eps_node WHERE id = $1
        UNION ALL SELECT n.id,n.name,n.type,n."parentId",n."order" FROM eps_node n JOIN tree t ON n."parentId"=t.id
      ) SELECT * FROM tree ORDER BY "order", name, id
    `, [projectId]);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const ancestry = (id: number) => {
      const result: EpsNode[] = [];
      const visited = new Set<number>();
      for (let n = byId.get(id); n && !visited.has(n.id); n = byId.get(n.parentId)) {
        visited.add(n.id);
        result.unshift(n);
      }
      return result;
    };
    let allowed = (_id: number) => true;
    let full = true;
    if (user.isTempUser) {
      if (!user.vendorContext || user.vendorContext.projectId !== projectId || !user.projectPermissions?.[projectId]?.includes(permission)) throw new ForbiddenException();
      if (['.MANAGE','.VERIFY','.LINK','.PUSH'].some(p=>permission.endsWith(p))) throw new ForbiddenException();
      full = false;
    } else if (!this.admin(user)) {
      const grants = (await this.assignments.getUserAssignments(user.id)).filter((a) => a.project?.id === projectId);
      // Global permissions still require a current project assignment. Restricted assignments retain their EPS boundary.
      if (!grants.length || !user.permissions?.includes(permission)) throw new ForbiddenException();
      const account = await this.db.manager.findOne(User, { where: { id: user.id, isActive: true }, relations: ['permissions', 'roles', 'roles.permissions'] });
      if (!account) throw new ForbiddenException('Account is not active.');
      const global = expandPermissions([...(account?.permissions || []).map((p) => p.permissionCode), ...(account?.roles || []).flatMap((r) => r.permissions.map((p) => p.permissionCode))]).includes(permission);
      const effective = global ? grants : grants.filter((a) => expandPermissions(a.roles.flatMap((r) => r.permissions.map((p) => p.permissionCode))).includes(permission));
      if (!effective.length) throw new ForbiddenException('Permission is not assigned in this project.');
      full = effective.some((a) => a.scopeType === 'FULL');
      allowed = (id) => full || effective.some((a) => a.scopeNode && ancestry(id).some((n) => n.id === a.scopeNode!.id));
      if (['.MANAGE','.LINK','.PUSH'].some(p=>permission.endsWith(p)) && !full) throw new ForbiddenException('Configuration and Planning integration require full project access.');
    }
    const structures = await this.db.manager.find(QualityFloorStructure, { where: { projectId }, relations: ['units', 'units.rooms'] });
    const structureMap = new Map(structures.map((f) => [f.floorId, f]));
    const locations: FinishingLocation[] = [];
    for (const floor of nodes.filter((n) => n.type === EpsNodeType.FLOOR && allowed(n.id)).sort((a,b)=>ancestry(a.id).slice(1).map(n=>n.name).join('/').localeCompare(ancestry(b.id).slice(1).map(n=>n.name).join('/'),undefined,{numeric:true}))) {
      const parents = ancestry(floor.id);
      const path = parents.slice(1).map((n) => n.name).join(' / ');
      const tower = parents.filter((n) => n.type === EpsNodeType.BLOCK || n.type === EpsNodeType.TOWER).map((n) => n.name).join(' / ') || 'Other floors';
      locations.push({ id: floor.id, name: floor.name, scope: 'FLOOR', floorId: floor.id, path, tower });
      for (const unit of (structureMap.get(floor.id)?.units || []).sort((a,b) => a.sequence-b.sequence || a.id-b.id)) {
        const unitPath = path + ' / ' + unit.name;
        locations.push({ id: unit.id, name: unit.name, scope: 'UNIT', floorId: floor.id, unitId: unit.id, path: unitPath, tower });
        for (const room of (unit.rooms || []).sort((a,b) => a.sequence-b.sequence || a.id-b.id)) {
          locations.push({ id: room.id, name: room.name, scope: 'ROOM', floorId: floor.id, unitId: unit.id, roomType: room.roomType, path: unitPath + ' / ' + room.name, tower });
        }
      }
    }
    return { project, locations, full, nodes };
  }

  private activities(projectId: number, manager: EntityManager = this.db.manager) {
    return manager.find(FinishingActivity, { where: { projectId }, order: { sequence: 'ASC', id: 'ASC' } });
  }

  private async options(projectId: number, full: boolean, cacheSchedule = false) {
    const orders = await this.db.manager.find(WorkOrder, { where: { projectId }, relations: ['vendor'] });
    const vendors = [...new Map(orders.filter((o) => o.vendor).map((o) => [o.vendor.id, { id: o.vendor.id, name: o.vendor.name }])).values()];
    if (!full) return { vendors, engineers: [], schedule: [] };
    const engineers = await this.db.query(`
      SELECT DISTINCT u.id, COALESCE(NULLIF(u."displayName", ''), u.username) AS name
      FROM "user" u JOIN user_project_assignment a ON a.user_id = u.id
      WHERE a.project_id = $1 AND a.status = 'ACTIVE' AND u."isActive" = true AND u."isTempUser" = false ORDER BY name
    `, [projectId]);
    const load = () => this.db.manager.find(Activity, { where: { projectId }, select: { id: true, activityName: true, activityCode: true }, order: { activityName: 'ASC' } });
    const schedule = await (cacheSchedule ? this.cache?.read('finishing', 'schedule-options', projectId, 30, load) ?? load() : load());
    return { vendors, engineers, schedule };
  }

  async boardOptions(projectId:number,user:any){
    const context=await this.context(projectId,user,'EXECUTION.FINISHING.READ');
    if(!context.full||user.isTempUser)return {engineers:[],schedule:[]};
    const {engineers,schedule}=await this.options(projectId,true,true);
    return {engineers,schedule};
  }

  async board(projectId: number, user: any, cacheSchedule = false, compact=false) {
    const context = await this.context(projectId, user, 'EXECUTION.FINISHING.READ');
    const all = await this.activities(projectId);
    const activities = all.filter((a) => !user.isTempUser || a.vendorId === user.vendorContext.vendorId);
    const valid = new Map(activities.map((a) => [a.id, a]));
    const locations = new Set(context.locations.map((l) => l.scope + ':' + l.id));
    const progress = (await this.db.manager.findBy(FinishingProgress, { projectId,activityId:In([...valid.keys()]) })).filter((p) => {
      const activity = valid.get(p.activityId);
      return activity && locations.has(activity.scope + ':' + p.targetId);
    });
    const options = await this.options(projectId, !compact && context.full && !user.isTempUser, cacheSchedule);
    if (user.isTempUser) options.vendors = options.vendors.filter((v) => v.id === user.vendorContext.vendorId);
    const targetSchedule = (await this.db.manager.findBy(FinishingTargetSchedule, { projectId,activityId:In([...valid.keys()]) })).filter(p => {
      const a = valid.get(p.activityId);
      return a && locations.has(a.scope + ':' + p.targetId);
    });
    return { project: { id: projectId, name: context.project.name }, locations: context.locations, activities, progress, targetSchedule, ...options, fullAccess: context.full };
  }

  async reorder(projectId:number,user:any,ids:number[]) {
    await this.context(projectId,user,'EXECUTION.FINISHING.MANAGE');
    return this.db.transaction(async m=>{await m.query('SELECT pg_advisory_xact_lock($1, $2)',[640018,projectId]);const all=await this.activities(projectId,m);if(ids.length!==all.length||new Set(ids).size!==ids.length||ids.some(id=>!all.some(a=>a.id===id)))throw new BadRequestException('Activity list changed. Refresh and retry.');for(const [sequence,id] of ids.entries())await m.update(FinishingActivity,{projectId,id},{sequence});return {ids};});
  }

  async savePlanningLinks(projectId:number,activityId:number,user:any,links:Record<string,number>) {
    const context=await this.context(projectId,user,'EXECUTION.FINISHING.LINK');
    return this.db.transaction(async m=>{
      await m.query('SELECT pg_advisory_xact_lock($1, $2)',[640018,projectId]);
      const a=await m.findOneBy(FinishingActivity,{projectId,id:activityId});if(!a||!a.active)throw new NotFoundException('Activity not available.');
      const valid=new Set((await m.findBy(Activity,{projectId})).map(s=>s.id));
      for(const [target,source] of Object.entries(links))if(!/^\d+$/.test(target)||!Number.isInteger(source)||!valid.has(source)||!context.locations.some(l=>l.id===Number(target)&&applies(a,l)))throw new BadRequestException('Invalid location or Planning activity in mapping.');
      a.planningLinks=links;const saved=await m.save(a);
      for(const source of new Set(Object.values(links)))await m.query('SELECT sync_finishing_planning_activity($1,$2,$3)',[source,user.id,String(user.displayName||user.username||user.id).slice(0,200)]);
      return saved;
    });
  }

  async pushPlanning(projectId:number,user:any) {
    await this.context(projectId,user,'EXECUTION.FINISHING.PUSH');
    return this.db.transaction(async m=>{await m.query('SELECT pg_advisory_xact_lock($1, $2)',[640018,projectId]);const all=await this.activities(projectId,m);const sources=new Set(all.filter(a=>a.active).flatMap(a=>Object.values(a.planningLinks||{})));let updated=0;for(const source of sources){const s=await m.findOneBy(Activity,{projectId,id:source});if(s){const [result]=await m.query('SELECT sync_finishing_planning_activity($1,$2,$3) AS updated',[source,user.id,String(user.displayName||user.username||user.id).slice(0,200)]);updated+=Number(result.updated||0);}}return {updated, sources:sources.size};});
  }

  async report(projectId: number, user: any, filters: { tower?: string; floor?: string; vendor?: string; category?: string; scope?: string; activity?: string }, format: string, mode = 'filtered') {
    if (!['pdf','xlsx'].includes(format)) throw new BadRequestException('Unsupported report format.');
    const board = await this.board(projectId, user);
    if (!['filtered','complete','dashboard'].includes(mode)) throw new BadRequestException('Invalid report mode.');
    if (mode === 'complete') filters = {};
    const choices = new Map<string, Set<string>>();
    for (const [field,value] of Object.entries(filters)) {
      if (!value) continue;
      if (typeof value !== 'string') throw new BadRequestException('Invalid filter.');
      let values: string[] = [value];
      if (value.startsWith('[')) {
        try { values = JSON.parse(value); } catch { throw new BadRequestException('Invalid filter.'); }
        if (!Array.isArray(values) || values.some(v => typeof v !== 'string')) throw new BadRequestException('Invalid filter.');
      }
      if (values.length) choices.set(field,new Set(values));
    }
    const match = (field:string,value:unknown)=>!choices.has(field)||choices.get(field)!.has(String(value));
    const activities = board.activities.filter(a => a.active && match('activity',a.id) && match('vendor',a.vendorId) && match('category',a.category || 'Uncategorized') && match('scope',a.scope));
    const locations = board.locations.filter(l => match('tower',l.tower) && match('floor',l.floorId));
    const progress = new Map(board.progress.map(p => [`${p.activityId}:${p.targetId}`, p]));
    const dates = new Map(board.targetSchedule.map(p => [`${p.activityId}:${p.targetId}`, p]));
    const date = (value?: string | null) => value?.split('-').reverse().join('-') || '';
    const rows: RegisterSnapshot['rows'] = [];
    if (mode === 'dashboard') {
      const today = new Date(Date.now()+330*60000).toISOString().slice(0,10);
      const groups = new Map<string,number[]>();
      for(const a of activities) for(const l of locations) if(applies(a,l)) {
        const id = `${a.id}:${l.id}`, p = progress.get(id);
        if(p?.status==='NOT_APPLICABLE') continue;
        const closed = p?.status==='VERIFIED'||(p?.status==='COMPLETED'&&!a.verificationRequired);
        const finish = p?.percent===100?p.completedTargetDate:dates.get(id)?.plannedFinish||a.plannedFinish;
        for(const group of ['Overall','Tower: '+l.tower,'Activity: '+a.name]) {
          const stats = groups.get(group) || [0,0,0,0,0,0,0,0];
          stats[0]++; stats[1]+=Number(a.weight); stats[2]+=Number(a.weight)*Number(p?.percent||0);
          stats[3]+=Number(closed); stats[4]+=Number(p?.status==='IN_PROGRESS');
          stats[5]+=Number(p?.status==='ON_HOLD'); stats[6]+=Number(!closed&&!!finish&&finish<today);
          stats[7]+=Number(a.verificationRequired&&p?.status==='COMPLETED');
          groups.set(group,stats);
        }
      }
      for(const [name,s] of groups) rows.push([name,s[0],s[1]?Math.round(s[2]/s[1]):0,...s.slice(3)]);
      const report: RegisterSnapshot = {title:'Finishing dashboard',project:board.project.name,generatedAt:new Date().toISOString(),dateLabel:'Snapshot',from:'',to:'',q:'',columns:['Group','Items','Progress (%)','Closed','WIP','On hold','Overdue','Awaiting verification'],rows,total:rows.length,page:1};
      return format==='xlsx'?registerExcel(report):registerPdf(report,{size:'A3',weights:[3,1,1,1,1,1,1,1.5]});
    }
    for (const a of activities) for(const l of locations) if (applies(a,l)) {
      const p = progress.get(`${a.id}:${l.id}`), s = dates.get(`${a.id}:${l.id}`);
      rows.push([l.path,a.name,a.category||'Uncategorized',a.scope,board.vendors.find(v=>v.id===a.vendorId)?.name||'',p?.status==='NOT_APPLICABLE'?null:p?.percent||0,(p?.status||'NOT_STARTED').replace(/_/g,' '),date(p?.percent===100?p.completedTargetDate:s?.plannedFinish||a.plannedFinish),date(p?.completedOn),p?.updatedByName||'',p?.remarks||'']);
    }
    const report: RegisterSnapshot = { title:'Finishing progress and completion schedule', project:board.project.name, generatedAt:new Date().toISOString(), dateLabel:'Snapshot', from:'', to:'', q:Object.entries(filters).filter(([,v])=>v).map(([k,v])=>`${k}: ${v}`).join(', '), columns:['Location','Activity','Category','Level','Vendor','Progress (%)','Status','Planned finish','Achieved finish','Updated by','Remarks'], rows,total:rows.length,page:1 };
    if(format==='xlsx')return registerExcel(report);
    const indices=[0,1,3,5,6,7,8,9,10];
    return registerPdf({...report,columns:indices.map(i=>report.columns[i]),rows:rows.map(r=>indices.map(i=>r[i]))},{size:'A3',weights:[2.5,2,0.75,0.8,1.1,1.15,1.15,1.5,2.5]});
  }

  async saveActivity(projectId: number, user: any, dto: SaveFinishingActivityDto, id?: number) {
    const context = await this.context(projectId, user, 'EXECUTION.FINISHING.MANAGE');
    const options = await this.options(projectId, context.full);
    if (!dto.name.trim()) throw new BadRequestException('Activity name is required.');
    if (dto.vendorId && !options.vendors.some((v) => v.id === dto.vendorId)) throw new BadRequestException('Vendor not assigned to this project.');
    if (dto.engineerId && !options.engineers.some((e) => Number(e.id) === dto.engineerId)) throw new BadRequestException('Engineer not assigned to this project.');
    if (dto.scheduleActivityId && !options.schedule.some((a) => a.id === dto.scheduleActivityId)) throw new BadRequestException('Schedule activity not in this project.');
    if (dto.plannedStart && dto.plannedFinish && dto.plannedStart > dto.plannedFinish) throw new BadRequestException('Planned finish must not precede start.');
    return this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, $2)', [640018, projectId]);
      const all = await this.activities(projectId, m);
      const old = id ? all.find((a) => a.id === id) : undefined;
      if (id && !old) throw new NotFoundException('Activity not found.');
      const names = dto.roomNames == null ? old?.roomNames ?? null : [...new Set(dto.roomNames.map(n => n.trim()).filter(Boolean))];
      const types = dto.roomTypes ?? old?.roomTypes ?? [];
      if (dto.scope === 'ROOM') {
        if (names != null && !names.length || names == null && !types.length) throw new BadRequestException('Select at least one applicable room.');
        if (names != null && names.some(name => !context.locations.some(l => l.scope === 'ROOM' && l.name.trim().toLowerCase() === name.toLowerCase()))) throw new BadRequestException('Select room names defined in this project.');
        if (names == null && !context.locations.some(l => l.scope === 'ROOM' && types.some(t => t.toLowerCase() === l.roomType?.toLowerCase()))) throw new BadRequestException('Select applicable room types defined in this project.');
      }
      if (old) {
        const proposed = { ...old, scope: dto.scope, roomNames: dto.scope === 'ROOM' ? names : null, roomTypes: dto.scope === 'ROOM' ? types : [] };
        const recorded = [...await m.findBy(FinishingProgress, { projectId, activityId: old.id }), ...await m.findBy(FinishingTargetSchedule, { projectId, activityId: old.id })];
        if (recorded.length && (old.scope !== dto.scope || recorded.some(p => !context.locations.some(l => l.id === p.targetId && applies(proposed,l))))) {
          throw new BadRequestException('This change would exclude locations with recorded progress. Retain those rooms or create a new activity.');
        }
        if(Object.keys(old.planningLinks||{}).some(id=>!context.locations.some(l=>l.id===Number(id)&&applies(proposed,l))))throw new BadRequestException('Remove affected Planning mappings before changing applicability.');
      }
      assertAcyclic(all, id || -1, dto.predecessorId ?? null);
      if (dto.active === false && all.some((a) => a.active && a.predecessorId === id)) throw new BadRequestException('Remove dependent activity links before archiving.');
      const next = m.create(FinishingActivity, {
        ...old, projectId, name: dto.name.trim(), description: dto.description?.trim() || '', scope: dto.scope,
        category: dto.category?.trim() ?? old?.category ?? '',
        entryMode: dto.entryMode ?? old?.entryMode ?? 'PERCENTAGE',
        roomTypes: dto.scope === 'ROOM' && names == null ? [...new Set(types.map(t => t.trim()).filter(Boolean))] : [],
        roomNames: dto.scope === 'ROOM' ? names : null,
        weight: dto.weight, sequence: dto.sequence ?? old?.sequence ?? all.length,
        predecessorId: dto.predecessorId ?? null, vendorId: dto.vendorId ?? null, engineerId: dto.engineerId ?? null,
        scheduleActivityId: dto.scheduleActivityId ?? null, plannedStart: dto.plannedStart ?? null, plannedFinish: dto.plannedFinish ?? null,
        verificationRequired: dto.verificationRequired ?? false, active: dto.active ?? true,
      });
      const saved = await m.save(next);
      const before = { plannedStart: old?.plannedStart ?? null, plannedFinish: old?.plannedFinish ?? null };
      const after = { plannedStart: saved.plannedStart, plannedFinish: saved.plannedFinish };
      await this.recordScheduleHistory(m, projectId, saved.id, 0, user, before, after);
      return saved;
    });
  }

  async deleteActivity(projectId: number, activityId: number, user: any) {
    await this.context(projectId, user, 'EXECUTION.FINISHING.MANAGE');
    return this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, $2)', [640018, projectId]);
      const activity = await m.findOneBy(FinishingActivity, { projectId, id: activityId });
      if (!activity) throw new NotFoundException('Activity not found.');
      const dependents = await m.findBy(FinishingActivity, { projectId, predecessorId: activityId });
      if (dependents.length) {
        throw new BadRequestException('Remove the predecessor link from these activities before deleting: ' + dependents.map(a => a.name).join(', '));
      }
      const history = await m.delete(FinishingProgressHistory, { projectId, activityId });
      const progress = await m.delete(FinishingProgress, { projectId, activityId });
      await m.delete(FinishingActivity, { projectId, id: activityId });
      return { id: activityId, status: 'DELETED', deletedProgress: progress.affected ?? 0, deletedHistory: history.affected ?? 0 };
    });
  }

  private resolveTarget(activities: FinishingActivity[], locations: FinishingLocation[], activityId: number, targetId: number, user: any) {
    const activity = activities.find((a) => a.id === activityId);
    const location = activity && locations.find((l) => l.id === targetId && applies(activity, l));
    if (!activity || !location || (user.isTempUser && activity.vendorId !== user.vendorContext.vendorId)) throw new NotFoundException('Activity or location not available.');
    return { activity, location };
  }

  async history(projectId: number, activityId: number, targetId: number, user: any) {
    const context = await this.context(projectId, user, 'EXECUTION.FINISHING.READ');
    this.resolveTarget(await this.activities(projectId), context.locations, activityId, targetId, user);
    return this.db.manager.find(FinishingProgressHistory, { where: { projectId, activityId, targetId }, order: { id: 'DESC' } });
  }

  async saveBatch(projectId:number,user:any,kind:'progress'|'schedule',entries:((SaveFinishingProgressDto|SaveFinishingScheduleDto)&{activityId:number;targetId:number})[]){
    const context=await this.context(projectId,user,kind==='progress'?'EXECUTION.FINISHING.UPDATE':'EXECUTION.FINISHING.SCHEDULE');
    const seen=new Set(entries.map(e=>e.activityId+':'+e.targetId));
    if(!entries.length||entries.length>100||seen.size!==entries.length)throw new BadRequestException('Use 1–100 distinct cells.');
    if(kind==='progress'&&entries.some(e=>!['NOT_STARTED','IN_PROGRESS','COMPLETED'].includes((e as SaveFinishingProgressDto).status)))
      throw new BadRequestException('Use individual actions for verification, holds and exclusions.');
    const verifierContext=kind==='progress'&&(this.admin(user)||(!user.isTempUser&&user.permissions?.includes('EXECUTION.FINISHING.VERIFY')))?
      this.admin(user)?context:await this.context(projectId,user,'EXECUTION.FINISHING.VERIFY').catch(e=>{if(e instanceof ForbiddenException)return null;throw e;}):null;
    return this.db.transaction(async m=>{
      await m.query('SELECT pg_advisory_xact_lock($1, $2)',[640018,projectId]);
      const actor=await m.findOne(User,{where:{id:user.id,isActive:true},select:{id:true,username:true,displayName:true}});
      if(!actor)throw new ForbiddenException('Account is not active.');
      const all=await this.activities(projectId,m);
      const ids=[...new Set(entries.map(e=>e.activityId))];
      const targets=entries.map(e=>e.targetId);
      const predecessors=all.filter(a=>ids.includes(a.id)&&a.predecessorId).map(a=>a.predecessorId!);
      const keys=(r:{activityId:number;targetId:number})=>r.activityId+':'+r.targetId;
      const progressMap=new Map((await m.findBy(FinishingProgress,[{projectId,activityId:In(ids),targetId:In(targets)},...(kind==='progress'&&predecessors.length?[{projectId,activityId:In(predecessors)}]:[])])).map(r=>[keys(r),r]));
      const dates=new Map((await m.findBy(FinishingTargetSchedule,{projectId,activityId:In(ids),targetId:In(targets)})).map(r=>[keys(r),r]));
      const sourceIds=entries.map(e=>all.find(a=>a.id===e.activityId)?.planningLinks?.[String(e.targetId)]).filter((v):v is number=>!!v);
      const sources=new Map((kind==='schedule'&&sourceIds.length?await m.findBy(Activity,{projectId,id:In(sourceIds)}):[]).map(r=>[r.id,r]));
      const progressHistory:FinishingProgressHistory[]=[];
      const scheduleHistory:FinishingScheduleHistory[]=[];
      const updates:FinishingProgress[]=[];
      const schedules:FinishingTargetSchedule[]=[];
      const errors:{activityId:number;targetId:number;error:string}[]=[];
      for(const entry of entries){
        const {activityId,targetId}=entry,id=keys(entry);
        try {
          if(kind==='schedule'){
            const dto=entry as SaveFinishingScheduleDto;
            if(dto.achievedFinish!==undefined||dto.plannedFinish===undefined|| (dto.plannedFinish!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(dto.plannedFinish)))throw new BadRequestException('Enter a valid target date only.');
      const { activity } = this.resolveTarget(all, context.locations, activityId, targetId, user);
      if (!activity.active) throw new BadRequestException('Activity is archived.');
      const progress = progressMap.get(id);
      const sourceId=activity.planningLinks?.[String(targetId)];
      const source=sourceId?sources.get(sourceId):null;
      if ((source?Number(source.percentComplete):Number(progress?.percent||0))>=100 || (!source&&progress&&!['NOT_STARTED','IN_PROGRESS'].includes(progress.status))) throw new BadRequestException('Only not started or WIP activities can change target dates.');
      const prior = dates.get(id);
      if ((prior?.revision || 0) !== dto.revision) throw new ConflictException('Schedule changed. Refresh and try again.');
      if (dto.plannedFinish === undefined && dto.achievedFinish === undefined) throw new BadRequestException('Enter a schedule date.');
      const next = m.create(FinishingTargetSchedule, { ...prior, projectId, activityId, targetId,
        floorTargetId: activity.scope === 'FLOOR' ? targetId : null,
        unitTargetId: activity.scope === 'UNIT' ? targetId : null,
        roomTargetId: activity.scope === 'ROOM' ? targetId : null,
        plannedFinish: dto.plannedFinish === undefined ? prior?.plannedFinish ?? null : dto.plannedFinish,
        achievedFinish: prior?.achievedFinish ?? null,
        revision: dto.revision + 1, updatedById: user.id });
            const before={plannedFinish:prior?.plannedFinish||activity.plannedFinish||null,achievedFinish:prior?.achievedFinish??null,plannedOverride:prior?.plannedFinish??null};
            const after={plannedFinish:next.plannedFinish||activity.plannedFinish||null,achievedFinish:next.achievedFinish,plannedOverride:next.plannedFinish};
            if(before.plannedOverride!==after.plannedOverride) scheduleHistory.push(m.create(FinishingScheduleHistory,{projectId,activityId,targetId,before,after,actorId:actor.id,actorName:(actor.displayName||actor.username).slice(0,200)}));
            schedules.push(next);
          }else{
            const dto=entry as SaveFinishingProgressDto,verify=false,remarks=dto.remarks?.trim()||'';
      const { activity, location } = this.resolveTarget(all, context.locations, activityId, targetId, user);
      if (!activity.active) throw new BadRequestException('Activity is archived.');
      if(activity.planningLinks?.[String(targetId)] && !verify) throw new BadRequestException('This progress is linked to Planning. Update it in the original Progress menu.');
      const percent = progressValue(dto.status, dto.percent, activity.entryMode);
      const prior = progressMap.get(id);
      if ((prior?.revision || 0) !== dto.revision) throw new ConflictException('Progress changed since you opened it. Refresh and try again.');
      if (prior?.status === 'VERIFIED' && !verifierContext?.locations.some((l) => l.id === targetId && l.scope === activity.scope)) throw new ForbiddenException('Verified progress can only be reopened by a verifier.');
      if (verify && prior?.status !== 'COMPLETED') throw new BadRequestException('Complete the activity before verification.');
      if (percent > 0 && activity.predecessorId) {
        const predecessor = all.find((a) => a.id === activity.predecessorId && a.active);
        if (!predecessor) throw new BadRequestException('Predecessor is unavailable.');
        const targets = dependencyLocations(predecessor, location, context.locations);
        const rows = targets.map(t=>progressMap.get(predecessor.id+':'+t.id)).filter(r=>!!r);
        if (!targets.length || targets.some((t) => !rows.some((r) => r.targetId === t.id && (r.status === 'NOT_APPLICABLE' || r.status === 'VERIFIED' || (!predecessor.verificationRequired && r.status === 'COMPLETED'))))) throw new BadRequestException('Complete the predecessor at the applicable location first.');
      }
      const name = (actor?.displayName || actor?.username || user.username || String(user.id)).slice(0, 200);
      const revision = (prior?.revision || 0) + 1;
      const target = percent===100&&prior?.percent!==100?dates.get(id):null;
      const saved = m.create(FinishingProgress, { ...prior, projectId, activityId, targetId,
        floorTargetId: activity.scope === 'FLOOR' ? targetId : null,
        unitTargetId: activity.scope === 'UNIT' ? targetId : null,
        roomTargetId: activity.scope === 'ROOM' ? targetId : null,
        percent, status: dto.status, remarks, updatedById: user.id, updatedByName: name, revision,
        completedOn:percent===100?(prior?.completedOn||new Date(Date.now()+330*60000).toISOString().slice(0,10)):null,
        completedTargetDate:percent===100?(prior?.percent===100?prior.completedTargetDate:target?.plannedFinish||activity.plannedFinish):null });
      progressHistory.push(m.create(FinishingProgressHistory, { projectId, activityId, targetId, percent, status: dto.status, remarks, actorId: user.id, actorName: name, revision }));
            updates.push(saved);
            progressMap.set(id,saved);
          }
        }catch(e){
          if(!(e instanceof BadRequestException||e instanceof ConflictException||e instanceof ForbiddenException||e instanceof NotFoundException))throw e;
          errors.push({activityId,targetId,error:e.message});
        }
      }
      const saved=kind==='progress'?await m.save(updates):await m.save(schedules);
      if(progressHistory.length)await m.insert(FinishingProgressHistory,progressHistory);
      if(scheduleHistory.length)await m.insert(FinishingScheduleHistory,scheduleHistory);
      return {saved,errors};
    });
  }

  async saveSchedule(projectId: number, activityId: number, targetId: number, user: any, dto: SaveFinishingScheduleDto) {
    if(dto.achievedFinish !== undefined) throw new BadRequestException('Achieved completion is derived from progress and cannot be edited.');
    const context = await this.context(projectId, user, 'EXECUTION.FINISHING.SCHEDULE');
    for (const date of [dto.plannedFinish, dto.achievedFinish]) {
      if (date != null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Use calendar dates.');
    }
    return this.db.transaction(async m => {
      await m.query('SELECT pg_advisory_xact_lock($1, $2)', [640018, projectId]);
      const all = await this.activities(projectId, m);
      const { activity } = this.resolveTarget(all, context.locations, activityId, targetId, user);
      if (!activity.active) throw new BadRequestException('Activity is archived.');
      const progress = await m.findOneBy(FinishingProgress,{projectId,activityId,targetId});
      const sourceId=activity.planningLinks?.[String(targetId)];
      const source=sourceId?await m.findOneBy(Activity,{projectId,id:sourceId}):null;
      if ((source?Number(source.percentComplete):Number(progress?.percent||0))>=100 || (!source&&progress&&!['NOT_STARTED','IN_PROGRESS'].includes(progress.status))) throw new BadRequestException('Only not started or WIP activities can change target dates.');
      const prior = await m.findOneBy(FinishingTargetSchedule, { projectId, activityId, targetId });
      if ((prior?.revision || 0) !== dto.revision) throw new ConflictException('Schedule changed. Refresh and try again.');
      if (dto.plannedFinish === undefined && dto.achievedFinish === undefined) throw new BadRequestException('Enter a schedule date.');
      const next = m.create(FinishingTargetSchedule, { ...prior, projectId, activityId, targetId,
        floorTargetId: activity.scope === 'FLOOR' ? targetId : null,
        unitTargetId: activity.scope === 'UNIT' ? targetId : null,
        roomTargetId: activity.scope === 'ROOM' ? targetId : null,
        plannedFinish: dto.plannedFinish === undefined ? prior?.plannedFinish ?? null : dto.plannedFinish,
        achievedFinish: prior?.achievedFinish ?? null,
        revision: dto.revision + 1, updatedById: user.id });
      const saved = await m.save(next);
      await this.recordScheduleHistory(m, projectId, activityId, targetId, user,
        { plannedFinish: prior?.plannedFinish || activity.plannedFinish || null, achievedFinish: prior?.achievedFinish ?? null, plannedOverride: prior?.plannedFinish ?? null },
        { plannedFinish: saved.plannedFinish || activity.plannedFinish || null, achievedFinish: saved.achievedFinish, plannedOverride: saved.plannedFinish });
      return saved;
    });
  }

  private async recordScheduleHistory(m: EntityManager, projectId: number, activityId: number, targetId: number, user: any, before: Record<string, string | null>, after: Record<string, string | null>) {
    if (Object.keys(after).every(k => before[k] === after[k])) return;
    const actor = await m.findOne(User, { where: { id: user.id, isActive: true }, select: { id: true, username: true, displayName: true } });
    if (!actor) throw new ForbiddenException('Account is not active.');
    await m.save(m.create(FinishingScheduleHistory, { projectId, activityId, targetId, before, after, actorId: actor.id, actorName: (actor.displayName || actor.username).slice(0,200) }));
  }

  async scheduleHistory(projectId: number, activityId: number, targetId: number, user: any) {
    const context = await this.context(projectId, user, 'EXECUTION.FINISHING.READ');
    const all = await this.activities(projectId);
    if (targetId === 0) {
      const activity = all.find(a => a.id === activityId);
      if (!activity || (user.isTempUser && activity.vendorId !== user.vendorContext.vendorId)) throw new NotFoundException('Activity not available.');
    } else this.resolveTarget(all, context.locations, activityId, targetId, user);
    return this.db.manager.find(FinishingScheduleHistory, { where: { projectId, activityId, targetId }, order: { id: 'DESC' } });
  }

  async update(projectId: number, activityId: number, targetId: number, user: any, dto: SaveFinishingProgressDto) {
    const verify = dto.status === 'VERIFIED';
    const context = await this.context(projectId, user, verify ? 'EXECUTION.FINISHING.VERIFY' : 'EXECUTION.FINISHING.UPDATE');
    const remarks = dto.remarks?.trim() || '';
    if (['ON_HOLD','NOT_APPLICABLE'].includes(dto.status) && !remarks) throw new BadRequestException('A reason is required.');
    if (dto.status === 'NOT_APPLICABLE') await this.context(projectId, user, 'EXECUTION.FINISHING.MANAGE');
    const verifierContext = verify || this.admin(user) ? context : user.isTempUser || !user.permissions?.includes('EXECUTION.FINISHING.VERIFY') ? null : await this.context(projectId, user, 'EXECUTION.FINISHING.VERIFY').catch((e) => {
      if (e instanceof ForbiddenException) return null;
      throw e;
    });
    const actor = await this.db.manager.findOne(User, { where: { id: user.id, isActive: true }, select: { id: true, username: true, displayName: true } });
    if (!actor) throw new ForbiddenException('Account is not active.');
    return this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, $2)', [640018, projectId]);
      const all = await this.activities(projectId, m);
      const { activity, location } = this.resolveTarget(all, context.locations, activityId, targetId, user);
      if (!activity.active) throw new BadRequestException('Activity is archived.');
      if(activity.planningLinks?.[String(targetId)] && !verify) throw new BadRequestException('This progress is linked to Planning. Update it in the original Progress menu.');
      const percent = progressValue(dto.status, dto.percent, activity.entryMode);
      const prior = await m.findOneBy(FinishingProgress, { projectId, activityId, targetId });
      if ((prior?.revision || 0) !== dto.revision) throw new ConflictException('Progress changed since you opened it. Refresh and try again.');
      if (prior?.status === 'VERIFIED' && !verifierContext?.locations.some((l) => l.id === targetId && l.scope === activity.scope)) throw new ForbiddenException('Verified progress can only be reopened by a verifier.');
      if (verify && prior?.status !== 'COMPLETED') throw new BadRequestException('Complete the activity before verification.');
      if (percent > 0 && activity.predecessorId) {
        const predecessor = all.find((a) => a.id === activity.predecessorId && a.active);
        if (!predecessor) throw new BadRequestException('Predecessor is unavailable.');
        const targets = dependencyLocations(predecessor, location, context.locations);
        const rows = targets.length ? await m.findBy(FinishingProgress, { projectId, activityId: predecessor.id, targetId: In(targets.map((t) => t.id)) }) : [];
        if (!targets.length || targets.some((t) => !rows.some((r) => r.targetId === t.id && (r.status === 'NOT_APPLICABLE' || r.status === 'VERIFIED' || (!predecessor.verificationRequired && r.status === 'COMPLETED'))))) throw new BadRequestException('Complete the predecessor at the applicable location first.');
      }
      const name = (actor?.displayName || actor?.username || user.username || String(user.id)).slice(0, 200);
      const revision = (prior?.revision || 0) + 1;
      const target = percent===100&&prior?.percent!==100?await m.findOneBy(FinishingTargetSchedule,{projectId,activityId,targetId}):null;
      const saved = await m.save(m.create(FinishingProgress, { ...prior, projectId, activityId, targetId,
        floorTargetId: activity.scope === 'FLOOR' ? targetId : null,
        unitTargetId: activity.scope === 'UNIT' ? targetId : null,
        roomTargetId: activity.scope === 'ROOM' ? targetId : null,
        percent, status: dto.status, remarks, updatedById: user.id, updatedByName: name, revision,
        completedOn:percent===100?(prior?.completedOn||new Date(Date.now()+330*60000).toISOString().slice(0,10)):null,
        completedTargetDate:percent===100?(prior?.percent===100?prior.completedTargetDate:target?.plannedFinish||activity.plannedFinish):null }));
      await m.save(m.create(FinishingProgressHistory, { projectId, activityId, targetId, percent, status: dto.status, remarks, actorId: user.id, actorName: name, revision }));
      return saved;
    });
  }
}
