import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlanningController } from './planning.controller';
import { PlanningService } from './planning.service';
import { WoActivityPlan } from './entities/wo-activity-plan.entity';
import { RecoveryPlan } from './entities/recovery-plan.entity';
import { BoqItem } from '../boq/entities/boq-item.entity';
import { Activity } from '../wbs/entities/activity.entity';
import { QuantityProgressRecord } from './entities/quantity-progress-record.entity';
import { BoqSubItem } from '../boq/entities/boq-sub-item.entity';
import { MeasurementElement } from '../boq/entities/measurement-element.entity';
import { MeasurementProgress } from '../boq/entities/measurement-progress.entity';
import { EpsNode } from '../eps/eps.entity';
import { WbsNode } from '../wbs/entities/wbs.entity';
import { ScheduleVersion } from './entities/schedule-version.entity';
import { ActivityRelationship } from '../wbs/entities/activity-relationship.entity';
import { WbsModule } from '../wbs/wbs.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProjectApprovalActorsModule } from '../common/project-approval-actors.module';
import { ActivityVersion } from './entities/activity-version.entity';
import { ScheduleVersionService } from './schedule-version.service';
import { SchedulingEngineService } from './scheduling-engine.service';
import { ImportExportService } from './import-export.service';
import { WorkOrderItem } from '../workdoc/entities/work-order-item.entity';
import { WorkOrder } from '../workdoc/entities/work-order.entity';
import { Vendor } from '../workdoc/entities/vendor.entity';
import { ReleaseStrategy } from './entities/release-strategy.entity';
import { ReleaseStrategyCondition } from './entities/release-strategy-condition.entity';
import { ReleaseStrategyStep } from './entities/release-strategy-step.entity';
import { ReleaseStrategyVersionAudit } from './entities/release-strategy-version-audit.entity';
import { UserProjectAssignment } from '../projects/entities/user-project-assignment.entity';
import { TempUser } from '../temp-user/entities/temp-user.entity';
import { User } from '../users/user.entity';
import { Role } from '../roles/role.entity';
import { ReleaseStrategyService } from './release-strategy.service';
import { TowerProgressService } from './tower-progress.service';
import { BuildingLineCoordinate } from './entities/building-line-coordinate.entity';
import { BuildingLineCoordinateService } from './building-line-coordinate.service';
import { IssueTrackerDepartment } from './entities/issue-tracker-department.entity';
import { IssueTrackerDeptProjectConfig } from './entities/issue-tracker-dept-project-config.entity';
import { IssueTrackerTag } from './entities/issue-tracker-tag.entity';
import { IssueTrackerIssue } from './entities/issue-tracker-issue.entity';
import { IssueTrackerStep } from './entities/issue-tracker-step.entity';
import { IssueTrackerActivityLog } from './entities/issue-tracker-activity-log.entity';
import { IssueTrackerAttachment } from './entities/issue-tracker-attachment.entity';
import { IssueTrackerNotification } from './entities/issue-tracker-notification.entity';
import { QualityFloorStructure } from '../quality/entities/quality-floor-structure.entity';
import { QualityUnit } from '../quality/entities/quality-unit.entity';
import { QualityRoom } from '../quality/entities/quality-room.entity';
import { IssueTrackerService } from './issue-tracker.service';
import { SmartDistributeService } from './smart-distribute.service';
import { MilestoneModule } from '../milestone/milestone.module';
import { CostService } from './cost.service';
import { CostController } from './cost.controller';
import { ExecutionProgressEntry } from '../execution/entities/execution-progress-entry.entity';
import { ExecutionProgressAdjustment } from '../execution/entities/execution-progress-adjustment.entity';
import { BudgetController } from './budget.controller';
import { BudgetService } from './budget.service';
import { Budget } from './entities/budget.entity';
import { BudgetLineItem } from './entities/budget-line-item.entity';
import { BudgetBoqMap } from './entities/budget-boq-map.entity';
import { BudgetLineActivityMap } from './entities/budget-line-activity-map.entity';
import { ProjectProfile } from '../eps/project-profile.entity';
import {
  ProjectHealthBurnRow,
  ProjectHealthCatchupPlan,
  ProjectHealthCycleMetric,
  ProjectHealthEscalationRule,
  ProjectHealthMilestone,
  ProjectHealthReport,
  ProjectHealthResourceRow,
  ProjectHealthRisk,
  ProjectHealthScoreConfig,
} from './entities/project-health.entity';
import { ProjectHealthController } from './project-health.controller';
import { ProjectHealthService } from './project-health.service';
import {
  FollowUpAction,
  ProjectTask,
  ProjectTaskComment,
  SiteJournalEntry,
} from './entities/planning-extension.entity';
import { PlanningExtensionController } from './planning-extension.controller';
import { PlanningExtensionService } from './planning-extension.service';
import {
  PlanningCustomTracker,
  PlanningCustomTrackerField,
  PlanningCustomTrackerRecord,
} from './entities/custom-tracker.entity';
import { CustomTrackerController } from './custom-tracker.controller';
import { CustomTrackerService } from './custom-tracker.service';
import { AiInsightsModule } from '../ai-insights/ai-insights.module';
import { WoAiMappingService } from './wo-ai-mapping.service';
import { WoAiReview } from './entities/wo-ai-review.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      WoActivityPlan,
      WoAiReview,
      RecoveryPlan,
      QuantityProgressRecord,
      BoqItem,
      Activity,
      ActivityRelationship,
      BoqSubItem,
      MeasurementElement,
      MeasurementProgress,
      WbsNode,
      EpsNode,
      ScheduleVersion,
      ActivityVersion,
      WorkOrderItem,
      WorkOrder,
      Vendor,
      ReleaseStrategy,
      ReleaseStrategyCondition,
      ReleaseStrategyStep,
      ReleaseStrategyVersionAudit,
      UserProjectAssignment,
      TempUser,
      User,
      Role,
      BuildingLineCoordinate,
      IssueTrackerDepartment,
      IssueTrackerDeptProjectConfig,
      IssueTrackerTag,
      IssueTrackerIssue,
      IssueTrackerStep,
      IssueTrackerActivityLog,
      IssueTrackerAttachment,
      IssueTrackerNotification,
      QualityFloorStructure,
      QualityUnit,
      QualityRoom,
      ExecutionProgressEntry,
      ExecutionProgressAdjustment,
      Budget,
      BudgetLineItem,
      BudgetBoqMap,
      BudgetLineActivityMap,
      ProjectProfile,
      ProjectHealthReport,
      ProjectHealthBurnRow,
      ProjectHealthResourceRow,
      ProjectHealthCycleMetric,
      ProjectHealthRisk,
      ProjectHealthCatchupPlan,
      ProjectHealthMilestone,
      ProjectHealthEscalationRule,
      ProjectHealthScoreConfig,
      ProjectTask,
      ProjectTaskComment,
      FollowUpAction,
      SiteJournalEntry,
      PlanningCustomTracker,
      PlanningCustomTrackerField,
      PlanningCustomTrackerRecord,
    ]),
    WbsModule,
    NotificationsModule,
    ProjectApprovalActorsModule,
    MilestoneModule,
    AiInsightsModule,
  ],
  controllers: [
    PlanningController,
    CostController,
    BudgetController,
    ProjectHealthController,
    PlanningExtensionController,
    CustomTrackerController,
  ],
  providers: [
    PlanningService,
    WoAiMappingService,
    CostService,
    BudgetService,
    ScheduleVersionService,
    ImportExportService,
    SchedulingEngineService,
    ReleaseStrategyService,
    TowerProgressService,
    BuildingLineCoordinateService,
    IssueTrackerService,
    SmartDistributeService,
    ProjectHealthService,
    PlanningExtensionService,
    CustomTrackerService,
  ],
  exports: [
    PlanningService,
    ScheduleVersionService,
    ReleaseStrategyService,
    TowerProgressService,
    BuildingLineCoordinateService,
    IssueTrackerService,
    CostService,
    BudgetService,
    ProjectHealthService,
    PlanningExtensionService,
    CustomTrackerService,
  ],
})
export class PlanningModule {}
