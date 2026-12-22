import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Not } from 'typeorm';
import {
  QualityInspection,
  InspectionStatus,
} from '../quality/entities/quality-inspection.entity';
import {
  InspectionWorkflowStep,
  WorkflowStepStatus,
} from '../quality/entities/inspection-workflow-step.entity';
import {
  ActivityObservation,
  ActivityObservationStatus,
} from '../quality/entities/activity-observation.entity';
import { QualityMaterialApprovalStep } from '../quality/entities/quality-material-approval-step.entity';
import { QualityMaterialTestObligation } from '../quality/entities/quality-material-test-obligation.entity';
import {
  QualityCubeTestRegister,
  QualityCubeTestStatus,
} from '../quality/entities/quality-cube-test-register.entity';
import { ProjectApprovalActorsService, EligibleApproverDto } from '../common/project-approval-actors.service';
import { TempUser } from '../temp-user/entities/temp-user.entity';

@Injectable()
export class PendingTasksService {
  constructor(
    @InjectRepository(QualityInspection)
    private readonly inspectionRepo: Repository<QualityInspection>,
    @InjectRepository(InspectionWorkflowStep)
    private readonly stepRepo: Repository<InspectionWorkflowStep>,
    @InjectRepository(ActivityObservation)
    private readonly obsRepo: Repository<ActivityObservation>,
    @InjectRepository(QualityMaterialApprovalStep)
    private readonly materialApprovalStepRepo: Repository<QualityMaterialApprovalStep>,
    @InjectRepository(QualityMaterialTestObligation)
    private readonly materialObligationRepo: Repository<QualityMaterialTestObligation>,
    @InjectRepository(QualityCubeTestRegister)
    private readonly cubeRegisterRepo: Repository<QualityCubeTestRegister>,
    private readonly approvalActors: ProjectApprovalActorsService,
    @InjectRepository(TempUser)
    private readonly tempUserRepo: Repository<TempUser>,
  ) {}

  async getVendorPendingTasks(userId: number, projectIds: number[]) {
    const reports = await Promise.all(projectIds.map((id) => this.getPendingTasks(userId, id)));
    const count = (key: Exclude<keyof Awaited<ReturnType<PendingTasksService['getPendingTasks']>>, 'items'>) =>
      reports.reduce((total, report) => total + report[key], 0);
    return {
      approvalsCount: count('approvalsCount'), raisedRFIsCount: count('raisedRFIsCount'),
      obsToCloseCount: count('obsToCloseCount'), vendorObsCount: count('vendorObsCount'),
      materialApprovalCount: count('materialApprovalCount'), materialTestAlertCount: count('materialTestAlertCount'),
      cubeTestAlertCount: count('cubeTestAlertCount'), totalCount: count('totalCount'),
      items: reports.flatMap((report) => report.items)
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    };
  }

  async getPendingTasks(userId: number, projectId?: number) {
    const actorCache = new Map<number, Promise<EligibleApproverDto[]>>();
    const getActor = async (id: number) => {
      if (!actorCache.has(id)) actorCache.set(id, this.approvalActors.getActors(id));
      return (await actorCache.get(id)!).find((actor) => actor.userId === userId);
    };
    // 1. RFIs pending my approval (Workflow steps assigned to me)
    const candidatePendingRFIs = await this.stepRepo.find({
      where: {
        status: WorkflowStepStatus.PENDING,
        ...(projectId ? { run: { inspection: { projectId } } } : {}),
      },
      relations: [
        'run',
        'run.inspection',
        'run.inspection.activity',
        'workflowNode',
      ],
    });
    const pendingRFIs = (await Promise.all(candidatePendingRFIs.map(async (step) => {
      const assignedUserIds = step.assignedUserIds?.length
        ? step.assignedUserIds
        : step.assignedUserId
          ? [step.assignedUserId]
          : [];
      const actor = await getActor(step.run.inspection.projectId);
      if (!actor || (actor.sourceType === 'TEMP_VENDOR' && !actor.vendorPermissions?.includes('QUALITY.INSPECTION.STAGE_APPROVE'))) return null;
      return assignedUserIds.includes(userId) || (step.assignedRoleId && actor.projectRoleIds.includes(step.assignedRoleId)) ? step : null;
    }))).filter((step): step is InspectionWorkflowStep => step !== null);

    // 2. RFIs raised by me that are still pending
    const raisedRFIs = await this.inspectionRepo.find({
      where: {
        requestedById: userId,
        status: Not(In([InspectionStatus.APPROVED, InspectionStatus.CANCELED])),
        ...(projectId ? { projectId } : {}),
      },
      relations: ['activity'],
    });

    // 3. Observations raised by me that are RECTIFIED (need closing)
    const observationsToClose = await this.obsRepo.find({
      where: {
        inspectorId: String(userId),
        status: ActivityObservationStatus.RECTIFIED,
        ...(projectId ? { inspection: { projectId } } : {}),
      },
      relations: ['activity', 'inspection'],
    });

    // 4. Observations pending my rectification (Vendor check)
    const tempUser = await this.tempUserRepo.findOne({
      where: { userId, ...(projectId ? { projectId } : {}), status: 'ACTIVE' },
      order: { id: 'DESC' },
    });
    let vendorObservations: ActivityObservation[] = [];
    if (tempUser?.vendorId) {
      vendorObservations = await this.obsRepo.find({
        where: {
          inspection: { vendorId: tempUser.vendorId },
          status: ActivityObservationStatus.PENDING,
          ...(projectId ? { inspection: { projectId } } : {}),
        },
        relations: ['activity', 'inspection'],
      });
    }

    const candidateMaterialApprovalSteps =
      await this.materialApprovalStepRepo.find({
        where: {
          status: 'PENDING',
          ...(projectId ? { run: { projectId } } : {}),
        },
        relations: ['run'],
      });
    const materialApprovalSteps = (await Promise.all(candidateMaterialApprovalSteps.map(async (step) => {
      const assignedUserIds = step.assignedUserIds?.length
        ? step.assignedUserIds
        : step.assignedUserId
          ? [step.assignedUserId]
          : [];
      const actor = await getActor(step.run.projectId);
      const permission = step.run.processCode === 'MATERIAL_TEST_RESULT_APPROVAL' ? 'QUALITY.MATERIAL_TEST.APPROVE' : 'QUALITY.MATERIAL_ITP.APPROVE';
      if (!actor || (actor.sourceType === 'TEMP_VENDOR' && !actor.vendorPermissions?.includes(permission))) return null;
      return assignedUserIds.includes(userId) || (step.assignedRoleId && actor.projectRoleIds.includes(step.assignedRoleId)) ? step : null;
    }))).filter((step): step is QualityMaterialApprovalStep => step !== null);

    const materialTestAlerts = await this.materialObligationRepo.find({
      where: {
        status: In(['DUE_SOON', 'OVERDUE']),
        ...(projectId ? { projectId } : {}),
      },
      relations: ['checkpoint', 'receipt'],
      order: { dueDate: 'ASC' },
    });
    const today = new Date().toISOString().slice(0, 10);
    const cubeTestAlerts = (
      await this.cubeRegisterRepo.find({
        where: {
          status: In([
            QualityCubeTestStatus.PENDING,
            QualityCubeTestStatus.DUE_TODAY,
            QualityCubeTestStatus.OVERDUE,
          ]),
          ...(projectId ? { projectId } : {}),
        },
        order: { dueDate: 'ASC' },
      })
    ).filter((cube) => cube.dueDate <= today);

    const items = [
      ...pendingRFIs.map((s) => ({
        type: 'RFI_APPROVAL',
        id: s.run.inspectionId,
        title: `RFI Approval: ${s.run.inspection.activity?.activityName}`,
        subtitle: s.workflowNode?.label,
        date: s.run.inspection.createdAt,
      })),
      ...raisedRFIs.map((i) => ({
        type: 'RFI_RAISED',
        id: i.id,
        title: `My RFI: ${i.activity?.activityName}`,
        subtitle: i.status,
        date: i.createdAt,
      })),
      ...observationsToClose.map((o) => ({
        type: 'OBS_CLOSE',
        id: o.id,
        title: `Observation Closure Needed`,
        subtitle: o.observationText,
        date: o.createdAt,
      })),
      ...vendorObservations.map((o) => ({
        type: 'OBS_RECTIFY',
        id: o.id,
        title: `Observation Rectification Needed`,
        subtitle: o.observationText,
        date: o.createdAt,
      })),
      ...materialApprovalSteps.map((step) => ({
        type:
          step.run.documentType === 'MATERIAL_ITP_TEMPLATE'
            ? 'MATERIAL_ITP_APPROVAL'
            : 'MATERIAL_TEST_APPROVAL',
        id: step.run.documentId,
        title:
          step.run.documentType === 'MATERIAL_ITP_TEMPLATE'
            ? 'Material ITP Approval Needed'
            : 'Material Test Result Approval Needed',
        subtitle: step.stepName || step.run.strategyName,
        date: step.createdAt,
      })),
      ...materialTestAlerts.map((obligation) => ({
        type: 'MATERIAL_TEST_DUE',
        id: obligation.id,
        title:
          obligation.status === 'OVERDUE'
            ? 'Material Test Overdue'
            : 'Material Test Expiring Soon',
        subtitle:
          obligation.checkpoint?.characteristic || obligation.materialName,
        date: obligation.dueDate || obligation.createdAt,
      })),
      ...cubeTestAlerts.map((cube) => ({
        type: 'CUBE_TEST_DUE',
        id: cube.id,
        title:
          cube.dueDate < today
            ? `${cube.testAge.replace('_', ' ')} Cube Test Overdue`
            : `${cube.testAge.replace('_', ' ')} Cube Test Due Today`,
        subtitle: [
          cube.cubeId,
          cube.locationText,
          cube.goLabel,
          cube.mixIdOrGrade,
        ]
          .filter(Boolean)
          .join(' | '),
        date: cube.dueDate,
      })),
    ];

    return {
      approvalsCount: pendingRFIs.length + materialApprovalSteps.length,
      raisedRFIsCount: raisedRFIs.length,
      obsToCloseCount: observationsToClose.length,
      vendorObsCount: vendorObservations.length,
      materialApprovalCount: materialApprovalSteps.length,
      materialTestAlertCount: materialTestAlerts.length + cubeTestAlerts.length,
      cubeTestAlertCount: cubeTestAlerts.length,
      totalCount: items.length,
      items: items.sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
      ),
    };
  }

}
