import { ForbiddenException } from '@nestjs/common';
import { createHash } from 'crypto';
import type { EntityManager, EntityTarget } from 'typeorm';
import { Activity } from '../wbs/entities/activity.entity';
import { QualityInspection } from '../quality/entities/quality-inspection.entity';
import { QualityInspectionStage } from '../quality/entities/quality-inspection-stage.entity';
import { QualityActivity } from '../quality/entities/quality-activity.entity';
import { QualityActivityList } from '../quality/entities/quality-activity-list.entity';
import { ActivityObservation } from '../quality/entities/activity-observation.entity';
import { QualityInspectionAttachment } from '../quality/entities/quality-inspection-attachment.entity';
import { QualityChecklistTemplate } from '../quality/entities/quality-checklist-template.entity';
import { SiteObservation } from '../quality/entities/site-observation.entity';
import { QualitySignatureQrSession } from '../quality/entities/quality-signature-qr-session.entity';
import { QualityDocument } from '../quality/entities/quality-document.entity';
import { QualityChecklist } from '../quality/entities/quality-checklist.entity';
import { ExecutionProgressEntry } from '../execution/entities/execution-progress-entry.entity';
import { EpsNode, EpsNodeType } from '../eps/eps.entity';
import { MicroSchedule } from '../micro-schedule/entities/micro-schedule.entity';
import { MicroScheduleActivity } from '../micro-schedule/entities/micro-schedule-activity.entity';
import { MicroDailyLog } from '../micro-schedule/entities/micro-daily-log.entity';

export function assertVendorProject(user: any, projectId: number, permission?: string) {
  if (user?.isTempUser && (!user.vendorProjects?.[projectId] ||
      (permission && !user.projectPermissions?.[projectId]?.includes(permission)))) {
    throw new ForbiddenException('Vendor access is not allowed for this project');
  }
}

export async function owningEpsProject(manager: EntityManager, id: unknown) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null;
  const nodes = manager.getRepository(EpsNode);
  let current = Number(id);
  const visited = new Set<number>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const node = await nodes.findOne({ where: { id: current }, select: { id: true, type: true, parentId: true } });
    if (!node) return null;
    if (node.type === EpsNodeType.PROJECT) return node.id;
    current = node.parentId;
  }
  return null;
}

// Resolve record ownership on the server; a project ID supplied by the client is not proof of ownership.
export async function resolveVendorRequestProject(manager: EntityManager, req: any): Promise<number | null> {
  const path = String(req.route?.path || req.path || '').replace(/^\/(?:api\/)?/, '').replace(/\/$/, '');
  if (!/^(quality|execution|snag|progress|micro-schedules|finishing)(\/|$)/.test(path)) return null;
  const params = req.params || {};
  const lookup = async (entity: EntityTarget<any>, id: unknown, select: string, numeric = true) => {
    const key = numeric ? Number(id) : id;
    if (!key || (numeric && !Number.isSafeInteger(key))) return null;
    return (await manager.getRepository(entity).findOne({ where: { id: key }, select: { [select]: true } }))?.[select] ?? null;
  };
  const inspection = (id: unknown) => lookup(QualityInspection, id, 'projectId');
  const activity = async (id: unknown) => lookup(QualityActivityList, await lookup(QualityActivity, id, 'listId'), 'projectId');
  const stage = async (id: unknown) => inspection(await lookup(QualityInspectionStage, id, 'inspectionId'));
  const checks: number[] = [];
  const add = (value: unknown) => {
    if (value == null || value === '') return;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) throw new ForbiddenException('Invalid project context');
    checks.push(id);
  };
  add(params.projectId);
  add(req.query?.projectId);
  add(req.body?.projectId);
  const requireOwner = async (owner: Promise<number | null>) => {
    const id = await owner;
    if (!id) throw new ForbiddenException('Project ownership could not be verified');
    add(id);
  };
  if (path.startsWith('quality/inspections')) {
    if (params.id || params.inspectionId) await requireOwner(inspection(params.id || params.inspectionId));
    if (params.stageId) await requireOwner(stage(params.stageId));
    if (params.attachmentId) await requireOwner(lookup(QualityInspectionAttachment, params.attachmentId, 'projectId', false));
    if (params.token) {
      const session = await manager.findOneBy(QualitySignatureQrSession, {
        tokenHash: createHash('sha256').update(String(params.token)).digest('hex'),
      });
      await requireOwner(inspection(session?.inspectionId));
    }
    if (req.body?.activityId || req.query?.activityId) await requireOwner(activity(req.body?.activityId || req.query?.activityId));
    if (req.body?.listId || req.query?.listId) await requireOwner(lookup(QualityActivityList, req.body?.listId || req.query?.listId, 'projectId'));
    if (req.body?.epsNodeId) await requireOwner(owningEpsProject(manager, req.body.epsNodeId));
    if (req.query?.epsNodeId) await requireOwner(owningEpsProject(manager, req.query.epsNodeId));
  } else if (path.startsWith('quality/activity-lists') && (params.listId || params.id)) {
    await requireOwner(lookup(QualityActivityList, params.listId || params.id, 'projectId'));
  } else if (path.startsWith('quality/activities') && params.id) {
    await requireOwner(activity(params.id));
    if (params.obsId) await requireOwner(activity(await lookup(ActivityObservation, params.obsId, 'activityId', false)));
    if (req.query?.inspectionId || req.body?.inspectionId) await requireOwner(inspection(req.query?.inspectionId || req.body?.inspectionId));
  } else if (path.startsWith('quality/site-observations') && params.id) {
    await requireOwner(lookup(SiteObservation, params.id, 'projectId', false));
  } else if (path.startsWith('quality/checklist-templates') && params.id) {
    await requireOwner(lookup(QualityChecklistTemplate, params.id, 'projectId'));
  } else if (path.startsWith('quality/documents') && params.id) {
    await requireOwner(lookup(QualityDocument, params.id, 'projectId'));
  } else if (path.startsWith('quality/checklists') && params.id) {
    await requireOwner(lookup(QualityChecklist, params.id, 'projectId'));
  } else if (path.startsWith('execution/')) {
    if (params.activityId || req.body?.activityId) await requireOwner(lookup(Activity, params.activityId || req.body.activityId, 'projectId'));
    if (params.logId) await requireOwner(lookup(ExecutionProgressEntry, params.logId, 'projectId'));
    if (params.epsNodeId || req.query?.epsNodeId || req.body?.epsNodeId) {
      await requireOwner(owningEpsProject(manager, params.epsNodeId || req.query?.epsNodeId || req.body?.epsNodeId));
    }
    if (Array.isArray(req.body?.logIds)) {
      for (const id of new Set(req.body.logIds)) await requireOwner(lookup(ExecutionProgressEntry, id, 'projectId'));
    }
  } else if (path.startsWith('micro-schedules')) {
    const schedule = (id: unknown) => lookup(MicroSchedule, id, 'projectId');
    const micro = async (id: unknown) => schedule(await lookup(MicroScheduleActivity, id, 'microScheduleId'));
    if (params.id) await requireOwner(path.startsWith('micro-schedules/activities/') ? micro(params.id) :
      path.startsWith('micro-schedules/logs/') ? micro(await lookup(MicroDailyLog, params.id, 'microActivityId')) : schedule(params.id));
    if (params.activityId || req.body?.parentActivityId) await requireOwner(lookup(Activity, params.activityId || req.body.parentActivityId, 'projectId'));
    if (req.body?.microActivityId) await requireOwner(micro(req.body.microActivityId));
    if (req.body?.microScheduleId) await requireOwner(schedule(req.body.microScheduleId));
  } else if (params.id || params.inspectionId || params.attachmentId) {
    return null;
  }
  if (new Set(checks).size > 1) throw new ForbiddenException('Conflicting project context');
  return checks[0] ?? null;
}
