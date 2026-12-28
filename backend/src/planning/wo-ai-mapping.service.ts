import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AiProviderError } from '../ai-insights/providers/ai-provider-error';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  AiJobConfigService,
  effectiveOutputLimit,
} from '../ai-insights/ai-job-config.service';
import { EpsNode } from '../eps/eps.entity';
import { getWoProjectTree } from './wo-project-tree';
import { Activity } from '../wbs/entities/activity.entity';
import { WbsNode } from '../wbs/entities/wbs.entity';
import { WorkOrderItem } from '../workdoc/entities/work-order-item.entity';
import {
  UserProjectAssignment,
  AssignmentStatus,
  ProjectScopeType,
} from '../projects/entities/user-project-assignment.entity';
import { User } from '../users/user.entity';
import { expandPermissions } from '../auth/permission-registry';
import {
  WoActivityPlan,
  MappingType,
  PlanningBasis,
} from './entities/wo-activity-plan.entity';
import { PlanningService } from './planning.service';
import {
  Candidate,
  LocationIdentity,
  MappingSource,
  locationCompatibility,
  exactScope,
  shortlist,
  parseSuggestions,
  WO_MAPPING_SKILL,
  mappingReasoningEffort,
  buildMappingMemory,
  mappingReferenceHints,
  resolveRecommendedScope,
  activityScope,
  measurementScope,
  compatibleWork,
  parentPackage,
  hasWorkEvidence,
  relatedWork,
  scheduleFloors,
  storedRecommendedScope,
} from './wo-ai-mapping.logic';
import { WoAiReview } from './entities/wo-ai-review.entity';
import { AiCompletionResponse } from '../ai-insights/providers/ai-provider.interface';

type Source = MappingSource & {
  bulkTargetId?: number;
  allocated: number;
  mapped: number;
  locationId: number | null;
  workOrder: string;
  vendor: string;
  existing: { activityId: number; quantity: number }[];
  unitConflict: boolean;
  eligible: boolean;
  reason: string;
};
const compact = (s: unknown, max = 300) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const round = (v: number) => Math.round(v * 1000) / 1000;

type RunState = 'RUNNING' | 'PAUSING' | 'PAUSED' | 'COMPLETED' | 'FAILED';
type RunScope = {
  towerKey: string;
  blockKey?: string;
  floorKey?: string;
  workOrder?: string;
  retryIds?: number[];
  parentSearch?: boolean;
};
function inRunScope(source: Source, scope: RunScope) {
  return source.eligible && source.existing.length === 0 && source.mapped === 0 &&
    source.location.towerKey === scope.towerKey && source.location.tower !== source.location.block &&
    (!scope.blockKey || source.location.blockKey === scope.blockKey) &&
    (!scope.floorKey || source.location.floorKey === scope.floorKey) &&
    (!scope.workOrder || source.workOrder === scope.workOrder);
}
function unresolved(row?: WoAiReview) {
  return row?.status === 'DEFERRED' || (row?.status === 'PROPOSED' && !row.activityId);
}
function parentCandidate(source: Source, target: Candidate) {
  const a = source.location, b = target.location;
  if (a.towerWide && b.floorKeys)
    return !!a.towerKey && a.towerKey === b.towerKey && !a.conflict && !b.conflict &&
      (!a.blockKey || !b.blockKey || a.blockKey === b.blockKey);
  if (!a.towerKey || a.towerKey !== b.towerKey || locationCompatibility(a, b) === 'CONFLICT') return false;
  if (a.towerWide) return !!b.floorKey || !!b.towerWide;
  if (b.floorKeys) return !!a.floorKey && b.floorKeys.includes(a.floorKey) && !a.unitKey;
  return !!a.floorKey && a.floorKey === b.floorKey && (a.unitKey || null) === (b.unitKey || null);
}
function parentCatalog(source: Source, candidates: Candidate[]) {
  return candidates.filter(c => parentCandidate(source, c) &&
    !source.existing.some(p => p.activityId === c.id))
    .map(c => ({ ...c, compatibility: locationCompatibility(source.location, c.location), score: 0 }));
}
type BlockRun = {
  scope: Omit<RunScope, 'retryIds'>;
  retry: boolean;
  parentSearch: boolean;
  scopeLabel: string;
  id: string;
  userId: number;
  blockKey: string;
  blockName: string;
  state: RunState;
  total: number;
  remaining: number[];
  highConfidence: number;
  recommendations: number;
  scopeOnly: number;
  noCandidates: number;
  noTarget: number;
  deferred: number;
  skipped: number;
  batches: number;
  batchSize: number;
  requestId: string | null;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  providerCalls: number;
  unknownTokens: number;
  unknownCost: number;
  error: string | null;
  startedAt: string;
  updatedAt: string;
  events: { at: string; stage: string; message: string }[];
};

@Injectable()
export class WoAiMappingService {
  private running = new Set<number>();
  private blockRuns = new Map<number, BlockRun>();
  private readonly logger = new Logger(WoAiMappingService.name);
  private readonly traces = new Map<
    string,
    {
      project: number;
      userId: number;
      updated: number;
      events: { at: string; stage: string; message: string }[];
    }
  >();
  constructor(
    private db: DataSource,
    private jobs: AiJobConfigService,
    private planning: PlanningService,
  ) {}

  private async access(projectId: number, user: any, permission: string) {
    if (user.isTempUser)
      throw new ForbiddenException(
        'WO AI mapping is available to internal project teams only.',
      );
    const project = await this.db.manager.findOneBy(EpsNode, {
      id: projectId,
      type: 'PROJECT' as any,
    });
    if (!project) throw new BadRequestException('Unknown project.');
    if (user.roles?.includes('Admin')) return;
    const assignment = await this.db.manager.findOne(UserProjectAssignment, {
      where: {
        project: { id: projectId },
        user: { id: user.id },
        status: AssignmentStatus.ACTIVE,
        scopeType: ProjectScopeType.FULL,
      },
      relations: ['roles', 'roles.permissions'],
    });
    const account = await this.db.manager.findOne(User, {
      where: { id: user.id, isActive: true },
      relations: ['permissions', 'roles', 'roles.permissions'],
    });
    const codes = expandPermissions(
      [
        ...(account?.permissions || []),
        ...[...(account?.roles || []), ...(assignment?.roles || [])].flatMap(
          (r) => r.permissions || [],
        ),
      ].map((p) => p.permissionCode),
    );
    if (
      !assignment ||
      !account ||
      (permission !== 'PLANNING.MATRIX.READ' &&
        !codes.includes('PLANNING.MATRIX.UPDATE')) ||
      !codes.includes(permission)
    )
      throw new ForbiddenException(
        'Full project mapping permission is required.',
      );
  }

  private async context(projectId: number, m: EntityManager = this.db.manager) {
    const nodes = await getWoProjectTree(m, projectId);
    const byNode = new Map(nodes.map((n) => [n.id, n]));
    const ancestry = (id: number) => {
      const out: EpsNode[] = [];
      const seen = new Set<number>();
      for (
        let n = byNode.get(id);
        n && !seen.has(n.id);
        n = byNode.get(n.parentId)
      ) {
        seen.add(n.id);
        if (n.id !== projectId) out.unshift(n);
      }
      return out;
    };
    const location = (id: number | null): LocationIdentity => {
      const path = (id ? ancestry(id) : []).reverse();
      const tower =
        path.find((n) => n.type === 'TOWER') ||
        path.find((n) => n.type === 'BLOCK');
      const floor = path.find((n) => n.type === 'FLOOR');
      const unit = path.find((n) => n.type === 'UNIT');
      const block = path.find((n) => n.type === 'BLOCK');
      return {
        tower: tower?.name || null,
        floor: floor?.name || null,
        towerKey: tower ? String(tower.id) : null,
        floorKey: floor ? String(floor.id) : null,
        unit: unit?.name || null,
        unitKey: unit ? String(unit.id) : null,
        towerWide: byNode.get(id!)?.type === 'TOWER',
        block: block?.name || null,
        blockKey: block ? String(block.id) : null,
      };
    };
    const scopeIds = nodes.map((n) => n.id);
    const [wbs, activities, items, plans] = await Promise.all([
      m.findBy(WbsNode, { projectId: In(scopeIds) }),
      m.getRepository(Activity).createQueryBuilder('a')
        .leftJoinAndSelect('a.wbsNode', 'wbs')
        .where('a.projectId IN (:...scopeIds)', { scopeIds })
        .andWhere(`(a.id IN (
          SELECT av."activityId" FROM activity_version av
          WHERE av."versionId" = (SELECT sv.id FROM schedule_version sv
            WHERE sv."projectId" = :projectId AND sv."versionType" = 'WORKING' AND sv."isActive"
            ORDER BY sv."createdOn" DESC, sv.id DESC LIMIT 1)
        ) OR (a."originVersionId" IS NULL AND NOT EXISTS (
          SELECT 1 FROM schedule_version sv WHERE sv."projectId" = :projectId
            AND sv."versionType" = 'WORKING' AND sv."isActive"
        )))`, { projectId })
        .getMany(),
      m
        .getRepository(WorkOrderItem)
        .createQueryBuilder('i')
        .leftJoinAndSelect('i.workOrder', 'wo')
        .leftJoinAndSelect('wo.vendor', 'vendor')
        .leftJoinAndSelect('i.boqItem', 'boq')
        .leftJoinAndSelect('i.boqSubItem', 'sub')
        .leftJoinAndSelect('i.measurementElement', 'measurement')
        .where('wo.projectId=:projectId', { projectId })
        .andWhere('wo.status IN (:...statuses)', {
          statuses: ['ACTIVE', 'IN_PROGRESS'],
        })
        .getMany(),
      m.findBy(WoActivityPlan, { projectId: In(scopeIds) }),
    ]);
    const wbsMap = new Map(wbs.map((n) => [n.id, n]));
    const itemMap = new Map(items.map((i) => [i.id, i]));
    const pathFor = (id?: number) => {
      const names: string[] = [];
      const seen = new Set<number>();
      for (
        let n = id ? wbsMap.get(id) : undefined;
        n && !seen.has(n.id);
        n = n.parentId ? wbsMap.get(n.parentId) : undefined
      ) {
        seen.add(n.id);
        names.unshift(n.wbsName);
      }
      return names;
    };
    const matchNode = (
      segments: string[],
      types: string[],
      parentKey?: string | null,
    ) => {
      const matches = nodes.filter(
        (n) =>
          types.includes(n.type) &&
          (!parentKey ||
            ancestry(n.id).some((a) => String(a.id) === parentKey)) &&
          segments.some(
            (s) =>
              norm(s) === norm(n.name) ||
              (n.type === 'TOWER' && /^tower\s/.test(norm(s)) &&
                norm(s).endsWith(' ' + norm(n.name).replace(/^tower\s+/, ''))) ||
              (norm(n.name).length > 2 &&
                (' ' + norm(s) + ' ').includes(' ' + norm(n.name) + ' ')),
          ),
      );
      return matches.length === 1 ? matches[0] : null;
    };
    const floorsByTower = new Map<number, EpsNode[]>();
    for (const node of nodes) {
      if (node.type !== 'FLOOR') continue;
      const tower = ancestry(node.id).find(n => n.type === 'TOWER');
      if (!tower) continue;
      const floors = floorsByTower.get(tower.id) || [];
      floors.push(node);
      floorsByTower.set(tower.id, floors);
    }
    const linkedActivityIds = new Set(plans.map((p) => p.activityId));
    const candidates: Candidate[] = activities
      .filter((a) => !a.isMilestone && a.activityType !== 'MILESTONE')
      .map((a) => {
        const parts = pathFor(a.wbsNode?.id);
        const direct = location(a.projectId);
        // Imported activities may belong to the project root while their WBS
        // node carries the physical floor or tower assignment.
        const wbsLocation = location(a.wbsNode?.projectId || null);
        const directNode = byNode.get(a.projectId);
        const wbsWithinDirect =
          !!a.wbsNode?.projectId &&
          ancestry(a.wbsNode.projectId).some((n) => n.id === a.projectId);
        const explicit =
          direct.floorKey || (direct.towerKey && !wbsWithinDirect)
            ? direct
            : wbsLocation.towerKey &&
                (wbsWithinDirect ||
                  !directNode ||
                  directNode.type === 'PROJECT')
              ? wbsLocation
              : direct;
        const segments = [...parts, a.activityName];
        const explicitNode = explicit.towerKey ? byNode.get(Number(explicit.towerKey)) : null;
        const block = explicit.blockKey ? byNode.get(Number(explicit.blockKey)) : matchNode(segments,['BLOCK']);
        const tower = explicitNode?.type==='TOWER' ? explicitNode :
          matchNode(segments,['TOWER'],block?String(block.id):null) || block || explicitNode;
        const span = tower && !explicit.unitKey
          ? scheduleFloors(a.activityName, floorsByTower.get(tower.id) || []) : null;
        const floor = explicit.floorKey
          ? byNode.get(Number(explicit.floorKey))
          : span ? (span.range ? null : span.matches[0]) : matchNode(
              segments,
              ['FLOOR'],
              tower ? String(tower.id) : null,
            );
        return {
          id: a.id,
          code: a.activityCode,
          name: a.activityName,
          path: parts.join(' / '),
          pathParts: parts,
          wbsNodeId: a.wbsNode?.id,
          hasWoLink: linkedActivityIds.has(a.id),
          location: {
            ...location(explicit.unitKey ? Number(explicit.unitKey) : tower ? floor?.id || tower.id : null),
            ...(span?.range && !explicit.floorKey ? {
              floorKeys: span.matches.map(n => String(n.id)),
              floorRange: a.activityName.trim(),
            } : {}),
            towerWide: !span?.range && !floor && !explicit.unitKey && tower?.type === 'TOWER' &&
              (!!explicit.towerWide || parts.some(part => /^tower\s/.test(norm(part)))),
            conflict: locationCompatibility(direct, wbsLocation) === 'CONFLICT' ||
              (!!explicit.floorKey && !!span && !span.matches.some(n => String(n.id) === explicit.floorKey)),
          },
        };
      });
    const byItem = new Map<number, WoActivityPlan[]>();
    for (const p of plans) {
      const list = byItem.get(p.workOrderItemId) || [];
      list.push(p);
      byItem.set(p.workOrderItemId, list);
    }
    const sources: Source[] = items
      .filter((i) => i.nodeType === 'MEASUREMENT')
      .map((i) => {
        const names: string[] = [];
        const seen = new Set<number>();
        for (
          let x: WorkOrderItem | undefined = i;
          x && !seen.has(x.id);
          x = x.parentWorkOrderItemId
            ? itemMap.get(x.parentWorkOrderItemId)
            : undefined
        ) {
          seen.add(x.id);
          names.unshift(x.description);
        }
        const rawId =
          i.measurementElement?.epsNodeId || i.boqItem?.epsNodeId || null;
        const locationId = rawId && byNode.has(rawId) ? rawId : null;
        const allocated = Number(i.allocatedQty || 0),
          existing = (byItem.get(i.id) || []).map((p) => ({
            activityId: p.activityId,
            quantity: Number(p.plannedQuantity || 0),
          })),
          mapped = round(existing.reduce((s, p) => s + p.quantity, 0));
        const unitConflict =
          !!i.measurementElement?.uom &&
          norm(i.uom) !== norm(i.measurementElement.uom);
        const conflict = locationCompatibility(location(i.measurementElement?.epsNodeId), location(i.boqItem?.epsNodeId)) === 'CONFLICT';
        const reason = conflict ? 'Measurement and BOQ locations conflict' :
          i.status === 'CANCELLED'
            ? 'Cancelled item'
            : !locationId
              ? 'Measurement EPS location missing'
              : unitConflict
                ? 'Measurement unit conflicts with WO unit'
                : !i.boqSubItemId ||
                    !(Number(i.rate) > 0 || Number(i.boqSubItem?.rate) > 0)
                  ? 'Missing BOQ sub-item or rate'
                  : allocated - mapped <= 0
                    ? 'No unallocated quantity'
                    : '';
        return {
          id: i.id,
          description: i.description,
          path: names.join(' / '),
          boq: [
            i.boqItem?.boqCode,
            i.boqItem?.description,
            i.boqSubItem?.description,
          ]
            .filter(Boolean)
            .join(' / '),
          measurement: [
            i.measurementElement?.elementName,
            i.measurementElement?.elementCategory,
            i.measurementElement?.elementType,
            i.measurementElement?.grid,
          ]
            .filter(Boolean)
            .join(' / '),
          location: {
            ...location(locationId),
            conflict,
            towerWide: !!i.measurementElement?.epsNodeId && byNode.get(locationId!)?.type === 'TOWER',
          },
          locationId,
          allocated,
          mapped,
          remaining: round(Math.max(0, allocated - mapped)),
          uom: i.uom,
          workOrder: i.workOrder.woNumber,
          vendor: i.workOrder.vendor?.name || '',
          existing,
          unitConflict,
          eligible: !reason,
          reason,
        };
      });
    const learn = buildMappingMemory(sources, candidates);
    const byId = new Map(candidates.map(c => [c.id, c]));
    for (const source of sources) {
      const match = source.eligible && learn(source, candidates);
      const target = match && byId.get(match.activityId);
      if (target && exactScope(source, target))
        Object.assign(source, { bulkTargetId: target.id });
    }
    return {
      sources,
      candidates,
      wbsNodes: wbs.map((n) => ({
        id: n.id,
        parentId: n.parentId,
        wbsCode: n.wbsCode,
        wbsName: n.wbsName,
      })),
      itemMap,
      activityById: new Map(activities.map((a) => [a.id, a])),
    };
  }

  private async getReviews(projectId: number) {
    return this.db.manager.findBy(WoAiReview, { projectId });
  }

  private autoActive(projectId: number) {
    const state = this.blockRuns.get(projectId)?.state;
    return state === 'RUNNING' || state === 'PAUSING';
  }

  private runEvent(run: BlockRun, stage: string, message: string) {
    run.updatedAt = new Date().toISOString();
    run.events.push({ at: run.updatedAt, stage, message });
    if (run.events.length > 150) run.events.splice(0, run.events.length - 150);
  }

  private runSnapshot(run: BlockRun, userId: number) {
    const { remaining, events, ...summary } = run;
    return {
      ...summary,
      pending: remaining.length,
      processed: summary.total - remaining.length,
      canControl: run.userId === userId,
      events: [
        ...events,
        ...(run.requestId ? this.traces.get(run.requestId)?.events || [] : []),
      ].slice(-150),
    };
  }

  async blockRunStatus(projectId: number, user: any) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    const run = this.blockRuns.get(projectId);
    return run ? this.runSnapshot(run, user.id) : null;
  }

  async startBlockRun(projectId: number, user: any, input: RunScope) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (!input || typeof input.towerKey !== 'string' || !input.towerKey.trim() ||
        [input.blockKey, input.floorKey, input.workOrder].some(v => v !== undefined && typeof v !== 'string'))
      throw new BadRequestException('Select a tower and valid location filters.');
    const { towerKey, blockKey, floorKey, workOrder, retryIds } = input;
    if (input.parentSearch && !retryIds)
      throw new BadRequestException('Select unresolved measurements for parent search.');
    const scope = { towerKey, blockKey, floorKey, workOrder };
    if (retryIds !== undefined && (!Array.isArray(retryIds) || !retryIds.length ||
        retryIds.length > 5000 || retryIds.some(id => !Number.isSafeInteger(id)) ||
        new Set(retryIds).size !== retryIds.length))
      throw new BadRequestException('Select distinct unresolved measurements to retry.');
    const previous = this.blockRuns.get(projectId);
    if (this.running.has(projectId) || this.autoActive(projectId))
      throw new BadRequestException('A mapping request is already running.');
    if (
      previous &&
      previous.state !== 'COMPLETED' &&
      previous.userId !== user.id
    )
      throw new ForbiddenException(
        'The existing block run belongs to another user.',
      );
    this.running.add(projectId);
    let run: BlockRun;
    try {
      await this.jobs.provider('WO_MAPPING');
      const [{ sources }, queue] = await Promise.all([
        this.context(projectId),
        this.getReviews(projectId),
      ]);
      const blockSources = sources.filter(s => inRunScope(s, scope));
      if (!blockSources.length)
        throw new BadRequestException(
          'No unmapped measurements in this selection.',
        );
      const queued = new Map(queue.map(q => [q.workOrderItemId, q]));
      const selected = new Set(retryIds);
      const remaining = blockSources
        .filter(s => retryIds ? selected.has(s.id) && unresolved(queued.get(s.id)) : !queued.has(s.id))
        .sort((a, b) => a.id - b.id)
        .map((s) => s.id);
      if (retryIds && remaining.length !== retryIds.length)
        throw new BadRequestException('Selection changed. Refresh and select only unresolved, unmapped items in this tower and floor.');
      const loc = blockSources[0].location;
      const now = new Date().toISOString();
      run = {
        scope, retry: !!retryIds, parentSearch: input.parentSearch === true,
        scopeLabel: [loc.block, loc.tower === loc.block ? null : loc.tower, floorKey ? loc.floor : 'All floors', workOrder].filter(Boolean).join(' / '),
        id: randomUUID(),
        userId: user.id,
        blockKey: blockKey || '',
        blockName: loc.block || towerKey,
        state: remaining.length ? 'RUNNING' : 'COMPLETED',
        total: remaining.length,
        remaining,
        highConfidence: 0,
        recommendations: 0,
        scopeOnly: 0,
        noCandidates: 0,
        noTarget: 0,
        deferred: 0,
        skipped: 0,
        batches: 0,
        batchSize: 0,
        requestId: null,
        tokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        costUsd: 0,
        providerCalls: 0,
        unknownTokens: 0,
        unknownCost: 0,
        error: null,
        startedAt: now,
        updatedAt: now,
        events: [],
      };
      this.blockRuns.set(projectId, run);
      this.runEvent(
        run,
        'AUTO',
        `${run.scopeLabel}: ${run.total} ${run.retry ? 'selected retries' : 'new measurements'}. Mapped items excluded.`,
      );
    } finally {
      this.running.delete(projectId);
    }
    if (run.state === 'RUNNING')
      void this.executeBlockRun(projectId, user, run);
    return this.runSnapshot(run, user.id);
  }

  async controlBlockRun(
    projectId: number,
    user: any,
    runId: string,
    action: 'pause' | 'resume',
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    const run = this.blockRuns.get(projectId);
    if (!run || run.id !== runId)
      throw new BadRequestException(
        'This block run is no longer available. Refresh the mapper.',
      );
    if (run.userId !== user.id)
      throw new ForbiddenException(
        'Only the user who started the run may control it.',
      );
    if (action === 'pause' && run.state === 'RUNNING') {
      run.state = 'PAUSING';
      this.runEvent(run, 'PAUSE', 'Finishing the active batch before pausing.');
    } else if (
      action === 'resume' &&
      (run.state === 'PAUSED' || run.state === 'FAILED')
    ) {
      if (this.running.has(projectId))
        throw new BadRequestException(
          'Wait for the current mapping request to finish.',
        );
      run.state = 'RUNNING';
      run.error = null;
      this.runEvent(
        run,
        'RESUME',
        'Continuing remaining measurements using the saved job settings.',
      );
      void this.executeBlockRun(projectId, user, run);
    } else if (
      action !== 'pause' ||
      (run.state !== 'PAUSING' && run.state !== 'PAUSED')
    ) {
      throw new BadRequestException(
        'This action is not available in the current run state.',
      );
    }
    return this.runSnapshot(run, user.id);
  }

  private recordRunUsage(run: BlockRun, response?: AiCompletionResponse) {
    if (response?.tokensUsed != null) run.tokens += response.tokensUsed;
    else run.unknownTokens++;
    run.inputTokens += response?.inputTokens ?? 0;
    run.outputTokens += response?.outputTokens ?? 0;
    run.reasoningTokens += response?.reasoningTokens ?? 0;
    if (response?.costUsd != null) run.costUsd += response.costUsd;
    else run.unknownCost++;
  }

  private async executeBlockRun(projectId: number, user: any, run: BlockRun) {
    try {
      while (run.state === 'RUNNING' && run.remaining.length) {
        // Re-read saved limits on every batch so a paused run can resume with new settings.
        const limits = await this.jobs.get('WO_MAPPING');
        if (run.state !== 'RUNNING') break;
        if (!limits.enabled)
          throw new BadRequestException('WO mapping job is disabled.');
        const ids = run.remaining.slice(
          0,
          Math.max(1, Math.min(100, limits.maxRows)),
        );
        run.batchSize = ids.length;
        run.requestId = randomUUID();
        this.runEvent(
          run,
          'BATCH',
          `Batch ${run.batches + 1}: ${ids.length} measurements; ${run.remaining.length} pending.`,
        );
        const result = await this.suggestBatch(
          projectId,
          user,
          ids,
          run.requestId,
          run,
        );
        const queue = new Map(result.queue.map((q) => [q.workOrderItemId, q]));
        const returned = new Set(result.rows.map((r) => r.source.id));
        const done = new Set<number>();
        for (const id of ids) {
          const q = queue.get(id);
          if (!returned.has(id)) {
            run.skipped++;
            done.add(id);
          } else if (q && !result.rows.find(r => r.source.id === id)?.budgetSkipped) {
            if (q.status === 'DEFERRED') run.deferred++;
            else if (q.origin === 'LEARNED' && q.activityId && result.rows.find(r => r.source.id === id)?.source.bulkTargetId === q.activityId)
              run.highConfidence++;
            else if (q.activityId) run.recommendations++;
            else {
              run.scopeOnly++;
              if (result.rows.find(r => r.source.id === id)?.choices.length) run.noTarget++;
              else run.noCandidates++;
            }
            done.add(id);
          }
        }
        run.events.push(...result.trace);
        run.requestId = null;
        run.batchSize = 0;
        if (!done.size)
          throw new BadRequestException(
            'No batch rows were processed. Check the configured input/output limits.',
          );
        run.remaining = run.remaining.filter((id) => !done.has(id));
        run.batches++;
        this.runEvent(
          run,
          'PROGRESS',
          `${run.total - run.remaining.length}/${run.total} processed; ${run.tokens} reported tokens.`,
        );
      }
      run.state = run.remaining.length ? 'PAUSED' : 'COMPLETED';
      this.runEvent(
        run,
        run.state,
        run.remaining.length
          ? `${run.remaining.length} measurements remaining.`
          : 'Selected measurements processed. Review proposals before confirming any links.',
      );
    } catch (error) {
      if (run.requestId)
        run.events.push(...(this.traces.get(run.requestId)?.events || []));
      run.requestId = null;
      run.batchSize = 0;
      run.state = 'FAILED';
      run.error =
        error instanceof HttpException
          ? error.message
          : 'Unexpected block run failure. Check server logs.';
      this.runEvent(run, 'ERROR', run.error);
    }
  }

  async discoverConfident(
    projectId: number,
    user: any,
    scope: {
      blockKey?: string;
      towerKey?: string;
      floor?: string;
      floorKey?: string;
      workOrder?: string;
    } = {},
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (
      !scope ||
      typeof scope !== 'object' ||
      Object.values(scope).some((v) => typeof v !== 'string')
    )
      throw new BadRequestException('Invalid mapping scope.');
    if (this.running.has(projectId) || this.autoActive(projectId))
      throw new BadRequestException(
        'Wait for the current mapping scan to finish.',
      );
    this.running.add(projectId);
    try {
      const [{ sources, candidates }, queue] = await Promise.all([
        this.context(projectId),
        this.getReviews(projectId),
      ]);
      const learn = buildMappingMemory(sources, candidates);
      const existing = new Map(queue.map((q) => [q.workOrderItemId, q]));
      const updates = sources.flatMap<Partial<WoAiReview>>((source) => {
        if (
          !source.eligible || source.existing.length > 0 || source.mapped > 0 ||
          (scope.floorKey && source.location.floorKey !== scope.floorKey) ||
          (scope.blockKey && source.location.blockKey !== scope.blockKey) ||
          (scope.towerKey && source.location.towerKey !== scope.towerKey) ||
          (scope.floor && source.location.floor !== scope.floor) ||
          (scope.workOrder && source.workOrder !== scope.workOrder)
        )
          return [];
        const previous = existing.get(source.id);
        const match = learn(source, candidates);
        if (!match)
          return previous?.origin === 'LEARNED' &&
            previous.status === 'PROPOSED'
            ? [
                {
                  projectId,
                  workOrderItemId: source.id,
                  status: 'DEFERRED' as const,
                  activityId: null,
                  origin: 'MANUAL' as const,
                  reason: 'Previous high-confidence evidence no longer matches',
                  updatedBy: user.id,
                },
              ]
            : [];
        return [
          {
            projectId,
            workOrderItemId: source.id,
            status: 'PROPOSED' as const,
            activityId: match.activityId,
            origin: 'LEARNED' as const,
            reason: match.reason,
            updatedBy: user.id,
          },
        ];
      });
      for (let i = 0; i < updates.length; i += 500)
        await this.db
          .getRepository(WoAiReview)
          .upsert(updates.slice(i, i + 500), ['projectId', 'workOrderItemId']);
      return {
        count: updates.filter((r) => r.origin === 'LEARNED').length,
        queue: await this.getReviews(projectId),
      };
    } finally {
      this.running.delete(projectId);
    }
  }

  private async referenceContexts(projectId: number, user: any) {
    const projects = user.roles?.includes('Admin')
      ? await this.db.manager.find(EpsNode, {
          where: { type: 'PROJECT' as any },
          select: { id: true },
          order: { id: 'ASC' },
        })
      : (
          await this.db.manager.find(UserProjectAssignment, {
            where: {
              user: { id: user.id },
              status: AssignmentStatus.ACTIVE,
              scopeType: ProjectScopeType.FULL,
            },
            relations: ['project'],
          })
        )
          .map((row) => row.project)
          .filter(Boolean);
    const contexts: { sources: Source[]; candidates: Candidate[] }[] = [];
    for (const id of [...new Set(projects.map((p) => p.id))].filter(
      (id) => id !== projectId,
    )) {
      try {
        await this.access(id, user, 'PLANNING.MATRIX.READ');
      } catch (e) {
        if (e instanceof ForbiddenException || e instanceof BadRequestException)
          continue;
        throw e;
      }
      const context = await this.context(id);
      contexts.push({
        sources: context.sources.filter(
          (s) => s.remaining === 0 && s.existing.length === 1,
        ),
        candidates: context.candidates,
      });
    }
    return contexts;
  }

  async catalog(projectId: number, user: any) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    const [{ sources, candidates, wbsNodes }, limits, job, queue] =
      await Promise.all([
        this.context(projectId),
        this.jobs.get('WO_MAPPING'),
        this.jobs.status('WO_MAPPING'),
        this.getReviews(projectId),
      ]);
    const reverse = new Map<number, number[]>();
    // Rebuild review options from the live schedule, including older unresolved runs.
    const unresolvedIds = new Set(queue.filter(q => q.status === 'PROPOSED' && !q.activityId)
      .map(q => q.workOrderItemId));
    const byTower = new Map<string, Candidate[]>();
    for (const c of candidates) {
      if (!c.location.towerKey) continue;
      const group = byTower.get(c.location.towerKey) || [];
      group.push(c);
      byTower.set(c.location.towerKey, group);
    }
    const reviewOptions = new Map<number, number[]>();
    for (const source of sources) {
      if (!source.eligible || !unresolvedIds.has(source.id) || !source.location.towerKey ||
          source.existing.length || source.mapped) continue;
      const local = (byTower.get(source.location.towerKey) || []).filter(c => parentCandidate(source, c));
      const choices = shortlist(source, local, limits.maxCandidates, [], true)
        .filter(c => exactScope(source, c) || parentPackage(source, c) || relatedWork(source, c) ||
          (c.score > 3 && hasWorkEvidence(source, c)));
      reviewOptions.set(source.id, choices.map(c => c.id));
    }
    const unlinked = candidates.filter(c => !c.hasWoLink);
    for (const source of sources) {
      if (!source.eligible || !source.location.towerKey) continue;
      const local = unlinked.filter(c => c.location.towerKey === source.location.towerKey &&
        (source.location.towerWide ? !!c.location.floorKey : locationCompatibility(source.location, c.location) === 'MATCH'));
      for (const choice of shortlist(source, local, limits.maxCandidates)) {
        if (choice.score <= 3) continue;
        const ids = reverse.get(choice.id) || [];
        if (ids.length < 3) ids.push(source.id);
        reverse.set(choice.id, ids);
      }
    }
    return {
      sources: sources.map(s => ({ ...s, reviewOptions: reviewOptions.get(s.id) })),
      candidates: candidates.map(c => ({ ...c, possibleMeasurements: reverse.get(c.id) })),
      wbsNodes,
      limits,
      job,
      queue,
      summary: {
        eligible: sources.filter((s) => s.eligible).length,
        locatedCandidates: candidates.filter((c) => c.location.tower).length,
        blocked: sources.reduce(
          (counts, s) => {
            if (s.reason) counts[s.reason] = (counts[s.reason] || 0) + 1;
            return counts;
          },
          {} as Record<string, number>,
        ),
      },
    };
  }

  async limits(projectId: number, user: any) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    return {
      limits: await this.jobs.get('WO_MAPPING'),
      job: await this.jobs.status('WO_MAPPING'),
      queue: await this.getReviews(projectId),
    };
  }

  async resolveQueuedRecommendations(
    projectId: number,
    user: any,
    scope: {
      blockKey?: string;
      towerKey?: string;
      floor?: string;
      floorKey?: string;
      workOrder?: string;
    } = {},
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (
      !scope ||
      typeof scope !== 'object' ||
      Object.values(scope).some((v) => typeof v !== 'string')
    )
      throw new BadRequestException('Invalid mapping scope.');
    if (this.running.has(projectId) || this.autoActive(projectId))
      throw new BadRequestException(
        'Pause the mapping run before resolving recommendations.',
      );
    this.running.add(projectId);
    try {
      const [{ sources, candidates }, queue] = await Promise.all([
        this.context(projectId),
        this.getReviews(projectId),
      ]);
      const byId = new Map(sources.map((s) => [s.id, s]));
      const updates = queue.flatMap((q) => {
        const s = byId.get(q.workOrderItemId);
        if (
          q.status !== 'PROPOSED' ||
          q.activityId ||
          !s?.eligible ||
          (scope.blockKey && s.location.blockKey !== scope.blockKey) ||
          (scope.towerKey && s.location.towerKey !== scope.towerKey) ||
          (scope.floorKey && s.location.floorKey !== scope.floorKey) ||
          (scope.floor && s.location.floor !== scope.floor) ||
          (scope.workOrder && s.workOrder !== scope.workOrder)
        )
          return [];
        const recommendation = storedRecommendedScope(q.reason);
        const match = recommendation
          ? resolveRecommendedScope(
              s,
              candidates.filter(
                (c) => !s.existing.some((p) => p.activityId === c.id),
              ),
              recommendation,
            )
          : null;
        return match
          ? [
              {
                projectId,
                workOrderItemId: s.id,
                activityId: match.id,
                status: q.status,
                origin: q.origin,
                reason:
                  `Resolved scope to ${match.code} - ${match.name}. ${q.reason}`.slice(
                    0,
                    1500,
                  ),
                updatedBy: user.id,
              },
            ]
          : [];
      });
      for (let i = 0; i < updates.length; i += 500)
        await this.db
          .getRepository(WoAiReview)
          .upsert(updates.slice(i, i + 500), ['projectId', 'workOrderItemId']);
      return { count: updates.length, queue: await this.getReviews(projectId) };
    } finally {
      this.running.delete(projectId);
    }
  }

  async updateQueue(
    projectId: number,
    user: any,
    ids: number[],
    action: 'defer' | 'retry',
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (this.running.has(projectId) || this.autoActive(projectId))
      throw new BadRequestException(
        'Wait for the active mapping request to finish.',
      );
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 5000 ||
      ids.some((id) => !Number.isInteger(id)) ||
      !['defer', 'retry'].includes(action)
    )
      throw new BadRequestException(
        'Select 1-5000 measurement IDs and a valid queue action.',
      );
    const { sources } = await this.context(projectId);
    const byId = new Map(sources.map((s) => [s.id, s]));
    if (ids.some((id) => !byId.get(id)?.eligible))
      throw new BadRequestException(
        'Only available measurements in this project may be queued.',
      );
    const repo = this.db.getRepository(WoAiReview);
    if (action === 'retry')
      await repo.delete({ projectId, workOrderItemId: In(ids) });
    else {
      const existing = new Map(
        (await this.getReviews(projectId)).map((row) => [
          row.workOrderItemId,
          row,
        ]),
      );
      await repo.upsert(
        [...new Set(ids)].map((workOrderItemId) => ({
          projectId,
          workOrderItemId,
          status: 'DEFERRED' as const,
          activityId: null,
          origin: 'MANUAL' as const,
          reason: existing.get(workOrderItemId)?.reason
            ? `Deferred by reviewer: ${existing.get(workOrderItemId)!.reason}`.slice(
                0,
                500,
              )
            : 'Deferred by reviewer',
          updatedBy: user.id,
        })),
        ['projectId', 'workOrderItemId'],
      );
    }
    return this.getReviews(projectId);
  }

  async trace(projectId: number, user: any, id: string) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    const t = this.traces.get(id);
    return t && t.project === projectId && t.userId === user.id ? t.events : [];
  }

  async suggest(
    projectId: number,
    user: any,
    ids: number[],
    requestId?: string,
  ) {
    return this.suggestBatch(projectId, user, ids, requestId);
  }

  private async searchParents(
    rows: { id: number; candidates: unknown[] }[],
    batch: { source: Source; choices: Candidate[] }[],
    allowed: Map<number, Set<number>>,
    skill: string,
    cap: number,
    request: (prompt: string, instruction: string) => Promise<AiCompletionResponse>,
    log: (stage: string, message: string) => void,
  ) {
    const catalog = new Map<number, Candidate>();
    for (const row of batch)
      if (allowed.has(row.source.id)) for (const c of row.choices) catalog.set(c.id, c);
    let response!: AiCompletionResponse;
    const parsed: ReturnType<typeof parseSuggestions> = new Map();
    const compare = async (items: typeof rows, ids: number[]): Promise<void> => {
      const page = new Set(ids);
      const options = new Map(items.map(r => [r.id, new Set([...allowed.get(r.id)!].filter(id => page.has(id)))]));
      const measurements = items.map(r => {
        const subset = options.get(r.id)!;
        return { ...r, candidates: subset.size === ids.length ? null : [...subset] };
      });
      const activities = ids.map(id => {
        const c = catalog.get(id)!;
        return [id, c.name, c.path, c.location.floorRange || c.location.floor, c.location.unit];
      });
      const prompt = JSON.stringify({ activities, measurements });
      if (prompt.length + skill.length > cap) {
        if (items.length > 1) {
          const mid = Math.ceil(items.length / 2);
          for (const part of [items.slice(0, mid), items.slice(mid)]) {
            const keys = new Set(part.flatMap(r => [...options.get(r.id)!]));
            await compare(part, [...keys]);
          }
          return;
        }
        if (ids.length < 2) throw new BadRequestException('Increase WO Mapping input characters to fit a complete WBS path.');
        const mid = Math.ceil(ids.length / 2);
        const winners: number[] = [];
        for (const part of [ids.slice(0, mid), ids.slice(mid)]) {
          await compare(items, part);
          const target = parsed.get(items[0].id)?.activityId;
          if (target) winners.push(target);
        }
        if (winners.length === 2 && ids.length === 2)
          throw new BadRequestException('Increase WO Mapping input characters to compare both WBS paths.');
        if (winners.length && (winners.length === 2 || !parsed.get(items[0].id)?.activityId))
          await compare(items, winners);
        return;
      }
      log('CATALOG', `Sending ${ids.length} activities with WBS for ${items.length} measurements.`);
      response = await request(prompt, skill);
      const result = parseSuggestions(response.text, options);
      for (const row of items) {
        const match = result.get(row.id);
        if (!match) throw new ServiceUnavailableException('AI omitted a measurement. No mapping was saved.');
        parsed.set(row.id, match);
      }
    };
    await compare(rows, [...catalog.keys()]);
    return { parsed, response };
  }

  private async suggestBatch(
    projectId: number,
    user: any,
    ids: number[],
    requestId?: string,
    run?: BlockRun,
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (this.running.has(projectId) || (!run && this.autoActive(projectId)))
      throw new BadRequestException(
        'A mapping AI request is already running for this project.',
      );
    const id =
      typeof requestId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(requestId)
        ? requestId
        : randomUUID();
    for (const [key, t] of this.traces)
      if (Date.now() - t.updated > 3600000 || this.traces.size >= 100)
        this.traces.delete(key);
    if (this.traces.has(id))
      throw new BadRequestException(
        'Request ID already used. Start a new request.',
      );
    const trace = {
      project: projectId,
      userId: user.id,
      updated: Date.now(),
      events: [] as { at: string; stage: string; message: string }[],
    };
    this.traces.set(id, trace);
    const log = (stage: string, message: string) => {
      trace.events.push({ at: new Date().toISOString(), stage, message });
      trace.updated = Date.now();
      this.logger.log(`[${id}] project=${projectId} ${stage}: ${message}`);
    };
    this.running.add(projectId);
    try {
      log(
        'START',
        `Selected ${Array.isArray(ids) ? ids.length : 0} measurements.`,
      );
      const { provider, config, limits } =
        await this.jobs.provider('WO_MAPPING');
      const outputCap = effectiveOutputLimit(config, limits);
      let reasoningEffort = mappingReasoningEffort(
        config.provider,
        config.model,
        limits.reasoningMode,
      );
      log(
        'MODEL',
        `${config.provider || 'provider'} / ${config.model}; rows ${limits.maxRows}; output cap ${outputCap} tokens (job ${limits.maxOutputTokens}, model ${config.maxTokens}); reasoning ${reasoningEffort ?? 'provider default'}.`,
      );
      if (
        config.provider === 'openrouter' &&
        config.endpoint &&
        !/^https:\/\/openrouter\.ai\/api\/v1\/?$/.test(config.endpoint)
      )
        throw new BadRequestException(
          'WO mapping OpenRouter configuration must use the OpenRouter endpoint.',
        );
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > limits.maxRows ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !Number.isInteger(id))
      )
        throw new BadRequestException(
          `Select 1-${limits.maxRows} distinct measurements.`,
        );
      const [{ sources, candidates }, queue] = await Promise.all([
        this.context(projectId),
        this.getReviews(projectId),
      ]);
      const lookup = new Map(sources.map((s) => [s.id, s]));
      const queued = new Map(queue.map((q) => [q.workOrderItemId, q]));
      const learn = buildMappingMemory(sources, candidates);
      log(
        'CONTEXT',
        `${sources.length} measurement leaves; ${candidates.length} schedule activities; ${candidates.filter((c) => c.location.tower).length} with resolved tower.`,
      );
      const rows = ids
        .filter((id) => {
          const source = lookup.get(id);
          if (!run) return !source?.existing.length && !source?.mapped;
          return !!source && inRunScope(source, run.scope) &&
            (run.retry ? unresolved(queued.get(id)) : !queued.has(id));
        })
        .map((id) => {
          const source = lookup.get(id);
          if (!source)
            throw new BadRequestException(
              'A selected item is not in this project.',
            );
          const available = run?.parentSearch ? candidates : candidates.filter(
            (c) => !source.existing.some((p) => p.activityId === c.id),
          );
          const choices = source.eligible
            ? run?.parentSearch ? parentCatalog(source, available)
              : shortlist(source, available, limits.maxCandidates)
            : [];
          const prior = run?.retry ? undefined : queued.get(id);
          const learned =
            !run?.parentSearch && source.eligible && (!prior || prior.status === 'DEFERRED')
              ? learn(source, available)
              : null;
          const previous =
            prior?.activityId &&
            available.find(
              (c) =>
                c.id === prior.activityId &&
                locationCompatibility(source.location, c.location) !==
                  'CONFLICT',
            );
          const activityId = source.eligible
            ? learned?.activityId ||
              (prior?.status === 'PROPOSED' && previous ? previous.id : null)
            : null;
          return {
            source,
            choices,
            activityId,
            reason:
              learned?.reason ||
              prior?.reason ||
              source.reason ||
              'No eligible AI match',
            origin: learned
              ? ('LEARNED' as const)
              : prior?.origin || ('AI' as const),
            queued: !!prior,
            budgetSkipped: false,
            learnedNow: !!learned,
            recommendation:
              prior?.status === 'PROPOSED' && prior.origin !== 'LEARNED',
            references: [] as {
              activity: string;
              scope: string;
              score: number;
            }[],
          };
        });
      const needsReference = rows.filter(
        (r) => r.source.eligible && !r.queued && !r.activityId,
      );
      if (needsReference.length) {
        // Other project records are only evidence. Their activity IDs never enter the target shortlist.
        const localHints = new Map(
          needsReference.map((row) => [
            row.source.id,
            mappingReferenceHints(sources, candidates, row.source),
          ]),
        );
        const external =
          limits.useProjectReferences === true &&
          needsReference.some((row) => !localHints.get(row.source.id)?.length)
            ? await this.referenceContexts(projectId, user)
            : [];
        for (const row of needsReference) {
          const local = localHints.get(row.source.id) || [];
          const foreign = local.length
            ? []
            : external.flatMap((c) =>
                mappingReferenceHints(c.sources, c.candidates, row.source),
              );
          row.references = [...local, ...foreign].slice(0, 3);
          if (row.references.length) {
            if (!run?.parentSearch) row.choices = shortlist(
              row.source,
              candidates.filter(
                (c) => !row.source.existing.some((p) => p.activityId === c.id) &&
                  (!run?.parentSearch || parentCandidate(row.source, c)),
              ),
              limits.maxCandidates,
              row.references,
              run?.parentSearch,
            );
            log(
              'REFERENCE',
              `Measurement ${row.source.id}: ${row.references.length} comparable saved mapping example(s) from ${local.length ? 'this project' : 'authorized projects'}.`,
            );
          }
        }
      }
      const batch = rows.filter(
        (r) => !r.queued && !r.activityId && r.source.eligible,
      );
      const allowed = new Map(
        batch.map((r) => [
          r.source.id,
          new Set(
            r.choices
              .filter(
                (c) => !r.source.existing.some((p) => p.activityId === c.id),
              )
              .map((c) => c.id),
          ),
        ]),
      );
      for (const r of rows) {
        if (r.queued && !r.learnedNow) {
          log(
            'QUEUE',
            `Measurement ${r.source.id}: existing review retained; no AI retry.`,
          );
          continue;
        }
        if (r.activityId) {
          log('LEARNED', `Measurement ${r.source.id}: ${r.reason}`);
          continue;
        }
        const count = allowed.get(r.source.id)?.size || 0;
        if (!count)
          r.reason =
            r.source.reason ||
            (!r.source.location.tower
              ? 'Source tower unresolved: select manually after checking EPS.'
              : 'No exact tower/floor candidate; review WBS/EPS context manually.');
        log(
          'SHORTLIST',
          `Measurement ${r.source.id}: ${count} ${run?.parentSearch ? 'in-scope schedule activities' : 'compatible or uncertain local candidates'}${count ? '' : '; requesting scope recommendation'}.`,
        );
      }
      const budgetDeferred = new Set<number>();
      const persist = async () => {
        const updates = rows
          .filter(
            (r) =>
              r.source.eligible &&
              (!r.queued || r.learnedNow) &&
              !budgetDeferred.has(r.source.id),
          )
          .map((r) => ({
            projectId,
            workOrderItemId: r.source.id,
            status:
              r.activityId || r.recommendation
                ? ('PROPOSED' as const)
                : ('DEFERRED' as const),
            activityId: r.activityId,
            reason: r.reason,
            origin: r.origin,
            updatedBy: user.id,
          }));
        if (updates.length)
          await this.db
            .getRepository(WoAiReview)
            .upsert(updates, ['projectId', 'workOrderItemId']);
        return this.getReviews(projectId);
      };
      const promptRows = batch.map(({ source: s, choices, references }) => ({
        workScope: compact(measurementScope(s)),
        id: s.id,
        description: compact(s.description),
        boq: compact(s.boq, 400),
        measurement: compact(s.measurement),
        path: compact(s.path, 400),
        location: [s.location.block, s.location.tower, s.location.floor, s.location.unit, s.location.towerWide ? 'tower total' : null],
        remaining: s.remaining,
        uom: s.uom,
        references: references.map((r) => [
          compact(r.scope, 150),
          compact(r.activity, 150),
        ]),
        candidates: run?.parentSearch ? [] : choices
          .filter((c) => allowed.get(s.id)?.has(c.id))
          .map((c) => [
            c.id,
            compact(activityScope(c)),
            compact(c.path, 300),
            c.location.tower,
            c.location.floorRange || c.location.floor,
            c.location.unit,
            c.compatibility,
          ]),
      }));
      // Keep the configured request ceilings without dropping evidence or silently spending on extra calls.
      const sendRows: typeof promptRows = [];
      const skill = run?.parentSearch ? WO_MAPPING_SKILL + `
Parent search, planning engineer mode. The shared activities catalog contains [activityId, activity name, full WBS, floor or range, unit]. Only consider IDs in each measurement's candidates list. A null candidates list means all catalog IDs. Compare every option. For EACH row:
1. Reconstruct the deliverable from BOQ, measurement, location and path. Separate location labels from work. Identify element, trade, material, operation, prerequisites and handover stage.
2. Compare all candidates, including broader packages. Prefer the same deliverable. Otherwise ask which executable activity could reasonably carry the measured work within its reporting scope. Use the WBS and accepted examples as evidence. The activity need not repeat the BOQ wording. Do not reject a plausible package solely because the exact task is absent.
3. Consider preparatory work, components and finishes of the same assembly. Examples: skirting under matching floor finishes; bore packing under waterproofing at penetrations; lift wall cladding under lift lobby stone or dado; termite treatment under applicable soil treatment; PCC under the correct base or foundation. Apply this reasoning to all trades. Never assume that an adjacent task, shared room, or shared material means inclusion. Do not use internal paint for exterior paint, kerb concrete for flooring PCC or doors for shaft covers.
4. Return the supplied numeric activityId for the strongest direct or related reporting option. In reason state the relationship and the specific inclusion to verify. If there is no defensible choice, return null, explain the missing work and give recommendedScope. Never invent an ID or quantity. One JSON row per measurement.` : WO_MAPPING_SKILL;
      let inputChars = skill.length + 2;
      for (const row of promptRows) {
        const size = JSON.stringify(row).length + (sendRows.length ? 1 : 0);
        if (
          inputChars + size > limits.maxInputChars ||
          (sendRows.length > 0 && (sendRows.length + 1) * 60 > outputCap)
        ) {
          budgetDeferred.add(row.id);
          allowed.delete(row.id);
        } else {
          sendRows.push(row);
          inputChars += size;
        }
      }
      for (const row of rows)
        if (budgetDeferred.has(row.source.id)) {
          row.budgetSkipped = true;
          row.reason =
            run?.retry ? 'Not processed: request budget reached. Previous review retained.'
              : 'Not processed: request budget reached. Remains in the new queue.';
        }
      if (budgetDeferred.size)
        log(
          'BUDGET',
          `${budgetDeferred.size} measurement(s) left for the next batch.`,
        );
      if (promptRows.length && !sendRows.length)
        throw new BadRequestException(
          'The input character cap is too small for even one measurement. Increase the WO Mapping input cap.',
        );
      const prompt = JSON.stringify(sendRows);
      if (!sendRows.length) {
        log(
          'SKIPPED',
          'No new rows need AI inference. No external request or token cost.',
        );
        return {
          rows,
          queue: await persist(),
          model: config.model,
          tokens: 0,
          inputChars: 0,
          requestId: id,
          trace: trace.events,
        };
      }
      log(
        'REQUEST',
        `Sending ${prompt.length + skill.length} input characters; no quantities will be saved.`,
      );
      if (
        limits.reasoningMode === 'auto' &&
        outputCap >= 4000 &&
        sendRows.some(
          (row) =>
            !row.candidates.length ||
            row.candidates.some((c) => c[6] === 'UNKNOWN') ||
            row.references.length > 0,
        )
      ) {
        reasoningEffort = mappingReasoningEffort(
          config.provider,
          config.model,
          'auto',
          true,
        );
        log(
          'REASONING',
          `Complex or missing-location recommendations: ${reasoningEffort ?? 'provider default'}.`,
        );
      }
      const request = async (prompt: string, instruction: string) => {
      let response;
      if (run) run.providerCalls++;
      try {
        response = await provider.complete({
          systemPrompt: instruction,
          userPrompt: prompt,
          maxTokens: outputCap,
          outputTokenCeiling: outputCap,
          temperature: 0,
          strictJson: true,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        });
      } catch (e) {
        if (run) this.recordRunUsage(run);
        if (e instanceof AiProviderError)
          throw new ServiceUnavailableException(
            `${e.message}${e.retryAfter ? ` Retry after ${e.retryAfter}.` : ''}`,
          );
        throw new ServiceUnavailableException(
          'AI provider failed. Check provider activity logs and connectivity; no mapping was saved.',
        );
      }
      if (run) this.recordRunUsage(run, response);
      log(
        'RESPONSE',
        `Model ${response.modelUsed}; finish ${response.finishReason || 'unknown'}; input ${response.inputTokens ?? 'unknown'}, output ${response.outputTokens ?? 'unknown'}, reasoning ${response.reasoningTokens ?? 'unknown'}, total ${response.tokensUsed ?? 'unknown'} tokens; cost ${response.costUsd == null ? 'unreported' : `USD ${response.costUsd}`}${response.generationId ? `; generation ${response.generationId}` : ''}.`,
      );
      const visibleTokens =
        response.outputTokens != null && response.reasoningTokens != null
          ? Math.max(0, response.outputTokens - response.reasoningTokens)
          : null;
      if (visibleTokens !== null)
        log(
          'OUTPUT',
          `${visibleTokens} visible answer tokens; ${response.reasoningTokens} reasoning tokens.`,
        );
      if (response.finishReason === 'length') {
        const exhausted =
          visibleTokens === 0 && Number(response.reasoningTokens) > 0;
        throw new ServiceUnavailableException(
          exhausted
            ? `Model spent the entire ${outputCap}-token output budget on reasoning and returned no usable answer. ${reasoningEffort === 'none' ? 'The provider did not honor reasoning off; select a model/provider that supports low or disabled reasoning.' : 'Use a model with low or disabled reasoning, or raise both model Max Tokens and WO Mapping Output Token Cap.'} No mapping was saved or automatically retried.`
            : `AI response truncated at ${outputCap} output tokens. Increase both model Max Tokens and WO Mapping Output Token Cap, or select fewer measurements. No mapping was saved or automatically retried.`,
        );
      }
      return response;
      };
      let response: AiCompletionResponse;
      let parsed: ReturnType<typeof parseSuggestions>;
      try {
        if (run?.parentSearch) {
          const result = await this.searchParents(sendRows, batch, allowed, skill, limits.maxInputChars, request, log);
          parsed = result.parsed;
          response = result.response;
        } else {
          response = await request(prompt, skill);
          parsed = parseSuggestions(response.text, allowed);
        }
      } catch (error) {
        if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
        throw new ServiceUnavailableException(
          'AI returned invalid mapping JSON. No mapping was saved.',
        );
      }
      for (const r of rows) {
        const match = parsed.get(r.source.id);
        if (match) {
          const fallback =
            !run?.parentSearch && !match.activityId && match.recommendedScope &&
            !/\b(?:no (?:suitable|matching|compatible|plausible|equivalent|direct|safe|valid|relevant|exact|such|candidate|match)|different (?:scope|trade|stage|location)|not equivalent|unrelated|incompatible)\b/i.test(match.reason)
              ? resolveRecommendedScope(
                  r.source,
                  candidates.filter(
                    (c) =>
                      !r.source.existing.some((p) => p.activityId === c.id),
                  ),
                  match.recommendedScope,
                )
              : null;
          r.activityId = match.activityId || (fallback && compatibleWork(r.source, fallback) &&
            allowed.get(r.source.id)?.has(fallback.id) ? fallback.id : null);
          r.reason = match.reason;
          r.recommendation = !!r.activityId || !!match.recommendedScope;
          if (match.recommendedScope)
            r.reason = `Suggested scope: ${match.recommendedScope}. ${match.reason}`;
          if (fallback && r.activityId)
            r.reason = `Resolved scope to ${fallback.code} - ${fallback.name}. ${r.reason}`;
          if (r.references.length && r.activityId) {
            r.origin = 'REFERENCE';
            r.reason =
              `Saved mapping precedent: ${r.references.map((h) => h.activity).join('; ')}. ${r.reason}`.slice(
                0,
                1000,
              );
          }
        }
      }
      if (run?.parentSearch) {
        for (const row of rows) {
          if (row.budgetSkipped) continue;
          row.recommendation = true;
          if (row.activityId) {
            row.reason = 'Parent suggestion: ' + row.reason;
          } else {
            const missing = parsed.get(row.source.id)?.recommendedScope || measurementScope(row.source);
            row.reason = `Suggested scope: ${missing}. ${row.choices.length ? parsed.get(row.source.id)?.reason || 'No supported match.' : 'No compatible work found at this location.'}`;
          }
          log('PARENT', `Measurement ${row.source.id}: ${row.choices.length} candidates; ${row.activityId ? 'activity ' + row.activityId : 'no target'}. ${compact(row.reason, 180)}`);
          log('OPTIONS', `Measurement ${row.source.id}: ${row.choices.filter(c => c.id === row.activityId).map(c => c.id + ' ' + compact(activityScope(c), 65)).join('; ') || 'none selected'}`);
        }
      }
      log(
        'REVIEW',
        `${rows.filter((r) => r.activityId !== null).length}/${rows.length} actual activity targets; ${rows.filter((r) => r.recommendation && !r.activityId).length} missing scopes without a link. Human approval required.`,
      );
      return {
        rows,
        queue: await persist(),
        model: response.modelUsed,
        tokens: response.tokensUsed,
        inputChars: prompt.length + skill.length,
        requestId: id,
        trace: trace.events,
      };
    } catch (e) {
      const message =
        e instanceof HttpException
          ? e.message
          : 'Internal AI mapping error. Check server logs using the request ID.';
      log('ERROR', message);
      if (e instanceof BadRequestException)
        throw new BadRequestException({
          message,
          requestId: id,
          trace: trace.events,
        });
      if (e instanceof HttpException)
        throw new HttpException(
          { message, requestId: id, trace: trace.events },
          e.getStatus(),
        );
      this.logger.error(
        `[${id}] Internal failure: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      throw new ServiceUnavailableException({
        message,
        requestId: id,
        trace: trace.events,
      });
    } finally {
      this.running.delete(projectId);
    }
  }

  async confirm(
    projectId: number,
    user: any,
    rows: {
      workOrderItemId: number;
      activityId: number;
      quantity: number;
      expectedRemaining: number;
      reason?: string;
      highConfidence?: boolean;
      verified?: boolean;
      bulkRecommendation?: boolean;
      expectedPath?: string;
      expectedLocation?: string;
      expectedSource?: string;
    }[],
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (this.autoActive(projectId))
      throw new BadRequestException(
        'Pause the automatic run before confirming mappings.',
      );
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      rows.length >
        (rows.every((r) => r?.highConfidence === true) ? 5000 : 100) ||
      rows.some(
        (r) =>
          !r ||
          !Number.isInteger(r.workOrderItemId) ||
          !Number.isInteger(r.activityId) ||
          !Number.isFinite(r.expectedRemaining),
      ) ||
      new Set(rows.map((r) => r.workOrderItemId)).size !== rows.length
    )
      throw new BadRequestException(
        'Confirm up to 100 unique measurements, or up to 5000 verified high-confidence links.',
      );
    return this.db.transaction(async (m) => {
      // Lock measurement rows in a stable order and re-read source facts before writing.
      await m
        .getRepository(WorkOrderItem)
        .createQueryBuilder('i')
        .where('i.id IN (:...ids)', {
          ids: rows.map((r) => r.workOrderItemId).sort((a, b) => a - b),
        })
        .orderBy('i.id', 'ASC')
        .setLock('pessimistic_write')
        .getMany();
      const { sources, candidates, itemMap, activityById } = await this.context(
        projectId,
        m,
      );
      const sourceById = new Map(sources.map((s) => [s.id, s])),
        candidateById = new Map(candidates.map((c) => [c.id, c]));
      const proposals = rows.some(r => r.bulkRecommendation)
        ? new Map((await m.findBy(WoAiReview, { projectId, workOrderItemId: In(rows.map(r => r.workOrderItemId)) }))
          .map(q => [q.workOrderItemId, q])) : new Map<number, WoAiReview>();
      const learn = rows.some((r) => r.highConfidence)
        ? buildMappingMemory(sources, candidates)
        : null;
      const affected = new Set<number>();
      const saved: WoActivityPlan[] = [];
      const pending: WoActivityPlan[] = [];
      for (const r of rows) {
        const s = sourceById.get(r.workOrderItemId),
          a = candidateById.get(r.activityId),
          i = itemMap.get(r.workOrderItemId);
        if (
          !s ||
          !a ||
          !i ||
          !s.eligible ||
          locationCompatibility(s.location, a.location) === 'CONFLICT' ||
          !Number.isFinite(r.quantity) ||
          r.quantity <= 0 ||
          round(r.quantity) !== r.quantity ||
          round(r.expectedRemaining) !== s.remaining ||
          r.quantity > s.remaining
        )
          throw new BadRequestException(
            `Measurement ${r.workOrderItemId}: quantity, location or activity changed; reload and review.`,
          );
        if (s.existing.some((p) => p.activityId === a.id))
          throw new BadRequestException(
            'Existing activity link must be maintained in the manual mapper.',
          );
        if (r.expectedPath !== a.path || r.expectedLocation !== JSON.stringify(a.location) ||
            r.expectedSource !== JSON.stringify([s.description, s.path, s.boq, s.measurement, s.uom, s.location]))
          throw new BadRequestException('Schedule or location changed. Refresh the review.');
        const compatibility = locationCompatibility(s.location, a.location);
        if (r.bulkRecommendation) {
          const proposal = proposals.get(s.id);
          if (proposal?.status !== 'PROPOSED' || proposal.activityId !== a.id ||
              proposal.reason?.startsWith('Parent suggestion:') || compatibility !== 'MATCH' ||
              !s.location.floorKey || !s.location.towerKey || s.location.floorKey !== a.location.floorKey ||
              s.location.towerKey !== a.location.towerKey || s.existing.length || s.mapped ||
              r.verified !== true)
            throw new BadRequestException('Recommendation changed or requires individual review.');
        }
        if (s.location.towerWide && ((!a.location.floorKey && !a.location.towerWide) || !a.location.towerKey ||
            !s.location.towerKey || s.location.towerKey !== a.location.towerKey))
          throw new BadRequestException('Choose a floor or a confirmed tower-level activity in the same tower.');
        if (r.highConfidence && (compatibility !== 'MATCH' || !exactScope(s, a) ||
            learn?.(s, candidates)?.activityId !== a.id))
          throw new BadRequestException(
            `Measurement ${s.id}: high-confidence evidence changed; review manually.`,
          );
        if (!r.highConfidence && (r.verified !== true || !compact(r.reason)))
          throw new BadRequestException(
            'Verify the scope and location and enter a review reason or quantity source.',
          );
        const plan = m.create(WoActivityPlan, {
          projectId: activityById.get(a.id)!.projectId,
          activityId: a.id,
          workOrderItemId: i.id,
          workOrderId: i.workOrder.id,
          vendorId: i.workOrder.vendor?.id,
          boqItemId: i.boqItemId,
          boqSubItemId: i.boqSubItemId,
          measurementId: i.measurementElementId,
          executionEpsNodeId: !s.location.floorKey && a.location.floorKey
            ? Number(a.location.unitKey || a.location.floorKey) : s.locationId,
          plannedQuantity: r.quantity,
          planningBasis: PlanningBasis.INITIAL,
          mappingType: MappingType.DIRECT,
          mappingRules: {
            mappingMode: 'AI_REVIEWED',
            reason: compact(r.reason, 500),
            ...(r.bulkRecommendation ? { proposal: proposals.get(s.id)?.reason, bulkVerified: true } : {}),
            sourcePath: s.path,
            measurementLocation: s.location,
            activityPath: a.path,
            remainingBefore: s.remaining,
          },
          createdBy: String(user.username || user.id),
        });
        pending.push(plan);
      }
      for (const plan of pending) {
        saved.push(await m.save(plan));
        affected.add(plan.activityId);
        await m.delete(WoAiReview, { projectId, workOrderItemId: plan.workOrderItemId });
      }
      for (const id of affected)
        await this.planning.updateActivityFinancials(id, m);
      return { created: saved.length, ids: saved.map((p) => p.id) };
    });
  }
}
