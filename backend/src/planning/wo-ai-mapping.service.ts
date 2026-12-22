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
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import {
  AiJobConfigService,
  effectiveOutputLimit,
} from '../ai-insights/ai-job-config.service';
import { EpsNode } from '../eps/eps.entity';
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
  shortlist,
  parseSuggestions,
  WO_MAPPING_SKILL,
  mappingReasoningEffort,
  buildMappingMemory,
} from './wo-ai-mapping.logic';
import { WoAiReview } from './entities/wo-ai-review.entity';

type Source = MappingSource & {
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

@Injectable()
export class WoAiMappingService {
  private running = new Set<number>();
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
      !codes.includes('PLANNING.MATRIX.UPDATE') ||
      !codes.includes(permission)
    )
      throw new ForbiddenException(
        'Full project mapping permission is required.',
      );
  }

  private async context(projectId: number, m: EntityManager = this.db.manager) {
    const nodes: EpsNode[] = await m.query(
      `WITH RECURSIVE tree AS (SELECT id,name,type,"parentId" FROM eps_node WHERE id=$1 UNION ALL SELECT n.id,n.name,n.type,n."parentId" FROM eps_node n JOIN tree t ON n."parentId"=t.id) SELECT * FROM tree`,
      [projectId],
    );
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
      return {
        tower: tower?.name || null,
        floor: floor?.name || null,
        towerKey: tower ? String(tower.id) : null,
        floorKey: floor ? String(floor.id) : null,
      };
    };
    const scopeIds = nodes.map((n) => n.id);
    const [wbs, activities, items, plans] = await Promise.all([
      m.findBy(WbsNode, { projectId: In(scopeIds) }),
      m.find(Activity, {
        where: { projectId: In(scopeIds), originVersionId: IsNull() },
        relations: ['wbsNode'],
      }),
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
              (norm(n.name).length > 2 &&
                (' ' + norm(s) + ' ').includes(' ' + norm(n.name) + ' ')),
          ),
      );
      return matches.length === 1 ? matches[0] : null;
    };
    const candidates: Candidate[] = activities
      .filter((a) => !a.isMilestone && a.activityType !== 'MILESTONE')
      .map((a) => {
        const parts = pathFor(a.wbsNode?.id);
        const explicit = location(a.projectId);
        const tower = explicit.towerKey
          ? byNode.get(Number(explicit.towerKey))
          : matchNode([...parts, a.activityName], ['TOWER']) ||
            matchNode([...parts, a.activityName], ['BLOCK']);
        const floor = explicit.floorKey
          ? byNode.get(Number(explicit.floorKey))
          : matchNode(
              [...parts, a.activityName],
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
          location: location(tower ? floor?.id || tower.id : null),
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
        const reason =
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
          location: location(locationId),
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
    return {
      sources,
      candidates,
      wbsNodes: wbs.map(n=>({id:n.id,parentId:n.parentId,wbsCode:n.wbsCode,wbsName:n.wbsName})),
      itemMap,
      activityById: new Map(activities.map((a) => [a.id, a])),
    };
  }

  private async getReviews(projectId: number) {
    return this.db.manager.findBy(WoAiReview, { projectId });
  }

  async catalog(projectId: number, user: any) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    const [{ sources, candidates, wbsNodes }, limits, job, queue] = await Promise.all([
      this.context(projectId),
      this.jobs.get('WO_MAPPING'),
      this.jobs.status('WO_MAPPING'),
      this.getReviews(projectId),
    ]);
    return {
      sources,
      candidates,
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

  async updateQueue(
    projectId: number,
    user: any,
    ids: number[],
    action: 'defer' | 'retry',
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (this.running.has(projectId))
      throw new BadRequestException(
        'Wait for the active mapping request to finish.',
      );
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 100 ||
      ids.some((id) => !Number.isInteger(id)) ||
      !['defer', 'retry'].includes(action)
    )
      throw new BadRequestException(
        'Select 1-100 measurement IDs and a valid queue action.',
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
      const existing = new Map((await this.getReviews(projectId)).map(row=>[row.workOrderItemId,row]));
      await repo.upsert(
        [...new Set(ids)].map((workOrderItemId) => ({
          projectId,
          workOrderItemId,
          status: 'DEFERRED' as const,
          activityId: null,
          origin: 'MANUAL' as const,
          reason: existing.get(workOrderItemId)?.reason ? `Deferred by reviewer: ${existing.get(workOrderItemId)!.reason}`.slice(0,500) : 'Deferred by reviewer',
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
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (this.running.has(projectId))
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
      const reasoningEffort = mappingReasoningEffort(
        config.provider,
        config.model,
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
      const rows = ids.map((id) => {
        const source = lookup.get(id);
        if (!source)
          throw new BadRequestException(
            'A selected item is not in this project.',
          );
        const available = candidates.filter(
          (c) => !source.existing.some((p) => p.activityId === c.id),
        );
        const choices = source.eligible
          ? shortlist(source, available, limits.maxCandidates)
          : [];
        const prior = queued.get(id);
        const learned =
          source.eligible && (!prior || prior.status === 'DEFERRED') ? learn(source, available) : null;
        const previous =
          prior?.activityId &&
          available.find(
            (c) =>
              c.id === prior.activityId &&
              locationCompatibility(source.location, c.location) === 'MATCH',
          );
        const activityId = source.eligible
          ? learned?.activityId || (prior?.status === 'PROPOSED' && previous ? previous.id : null)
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
          learnedNow: !!learned,
        };
      });
      const batch = rows.filter(
        (r) =>
          !r.queued &&
          !r.activityId &&
          r.choices.length &&
          r.source.location.tower,
      );
      const allowed = new Map(
        batch.map((r) => [
          r.source.id,
          new Set(
            r.choices
              .filter(
                (c) =>
                  c.compatibility === 'MATCH' &&
                  !r.source.existing.some((p) => p.activityId === c.id),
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
          `Measurement ${r.source.id}: ${count} exact location candidates${count ? '' : `; ${r.reason}`}.`,
        );
      }
      const budgetDeferred = new Set<number>();
      const persist = async () => {
        const updates = rows
          .filter((r) => r.source.eligible && (!r.queued || r.learnedNow) && !budgetDeferred.has(r.source.id))
          .map((r) => ({
            projectId,
            workOrderItemId: r.source.id,
            status: r.activityId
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
      const promptRows = batch
          .filter((r) => allowed.get(r.source.id)?.size)
          .map(({ source: s, choices }) => ({
            id: s.id,
            description: compact(s.description),
            boq: compact(s.boq, 400),
            measurement: compact(s.measurement),
            path: compact(s.path, 400),
            location: [s.location.tower, s.location.floor],
            remaining: s.remaining,
            uom: s.uom,
            candidates: choices
              .filter((c) => allowed.get(s.id)?.has(c.id))
              .map((c) => [
                c.id,
                compact(c.name),
                compact(c.path, 300),
                c.location.tower,
                c.location.floor,
              ]),
          }));
      // Keep the configured request ceilings without dropping evidence or silently spending on extra calls.
      const sendRows: typeof promptRows = [];
      let inputChars = WO_MAPPING_SKILL.length + 2;
      for (const row of promptRows) {
        const size = JSON.stringify(row).length + (sendRows.length ? 1 : 0);
        if (inputChars + size > limits.maxInputChars || (sendRows.length > 0 && (sendRows.length + 1) * 60 > outputCap)) {
          budgetDeferred.add(row.id);
          allowed.delete(row.id);
        } else { sendRows.push(row); inputChars += size; }
      }
      for (const row of rows) if (budgetDeferred.has(row.source.id)) row.reason = 'Not processed: request budget reached. Remains in the new queue.';
      if (budgetDeferred.size) log('BUDGET', `${budgetDeferred.size} measurement(s) left in the new queue for the next batch.`);
      if (promptRows.length && !sendRows.length) throw new BadRequestException('The input character cap is too small for even one measurement. Increase the WO Mapping input cap.');
      const prompt = JSON.stringify(sendRows);
      if (!batch.length || ![...allowed.values()].some((s) => s.size)) {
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
        `Sending ${prompt.length + WO_MAPPING_SKILL.length} input characters; no quantities will be saved.`,
      );
      let response;
      try {
        response = await provider.complete({
          systemPrompt: WO_MAPPING_SKILL,
          userPrompt: prompt,
          maxTokens: outputCap,
          temperature: 0,
          strictJson: true,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        });
      } catch (e) {
        if (e instanceof AiProviderError)
          throw new ServiceUnavailableException(
            `${e.message}${e.retryAfter ? ` Retry after ${e.retryAfter}.` : ''}`,
          );
        throw new ServiceUnavailableException(
          'AI provider failed. Check provider activity logs and connectivity; no mapping was saved.',
        );
      }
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
      let parsed;
      try {
        parsed = parseSuggestions(response.text, allowed);
      } catch {
        throw new ServiceUnavailableException(
          'AI returned invalid mapping JSON. No mapping was saved.',
        );
      }
      for (const r of rows) {
        const match = parsed.get(r.source.id);
        if (match) {
          r.activityId = match.activityId;
          r.reason = match.reason;
        }
      }
      log(
        'REVIEW',
        `${rows.filter((r) => r.activityId !== null).length}/${rows.length} suggestions. Human approval required.`,
      );
      return {
        rows,
        queue: await persist(),
        model: response.modelUsed,
        tokens: response.tokensUsed,
        inputChars: prompt.length + WO_MAPPING_SKILL.length,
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
    }[],
  ) {
    await this.access(projectId, user, 'PLANNING.MATRIX.AI');
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      rows.length > 100 ||
      rows.some(
        (r) =>
          !r ||
          !Number.isInteger(r.workOrderItemId) ||
          !Number.isInteger(r.activityId) ||
          !Number.isFinite(r.expectedRemaining),
      ) ||
      new Set(rows.map((r) => r.workOrderItemId)).size !== rows.length
    )
      throw new BadRequestException('Confirm 1-100 unique measurements.');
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
      const affected = new Set<number>();
      const saved: WoActivityPlan[] = [];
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
        const compatibility = locationCompatibility(s.location, a.location);
        if (compatibility === 'UNKNOWN' && !compact(r.reason))
          throw new BadRequestException(
            'Provide a reason for manually confirming an uncertain location.',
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
          executionEpsNodeId: s.locationId,
          plannedQuantity: r.quantity,
          planningBasis: PlanningBasis.INITIAL,
          mappingType: MappingType.DIRECT,
          mappingRules: {
            mappingMode: 'AI_REVIEWED',
            reason: compact(r.reason, 500),
            sourcePath: s.path,
            measurementLocation: s.location,
            activityPath: a.path,
            remainingBefore: s.remaining,
          },
          createdBy: String(user.username || user.id),
        });
        saved.push(await m.save(plan));
        affected.add(a.id);
        await m.delete(WoAiReview, { projectId, workOrderItemId: s.id });
      }
      for (const id of affected)
        await this.planning.updateActivityFinancials(id, m);
      return { created: saved.length, ids: saved.map((p) => p.id) };
    });
  }
}
