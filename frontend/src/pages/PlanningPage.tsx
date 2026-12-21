import { useSearchParams, useParams } from "react-router-dom";
import PlanningDashboard from "../components/planning/PlanningDashboard"; // Path adjustment needed depending on folder structure
import SchedulePage from "./SchedulePage";
import PlanningMatrix from "../components/planning/PlanningMatrix";
import ExecutionMapper from "../components/planning/mapper/ExecutionMapper";
import WorkingScheduleList from "../components/planning/versions/WorkingScheduleList";
// import ActivityDistributor from '../components/planning/distributor/ActivityDistributor';

import { Construction, CheckSquare } from "lucide-react"; // Split unused
import WorkDocManager from "../components/workdoc/WorkDocManager";
import LookAheadView from "../components/planning/LookAheadView";
import MicroSchedulePage from "./micro-schedule/MicroSchedulePage";
import { VendorUserManagementPage } from "./planning/VendorUserManagementPage";
import ReleaseStrategyPage from "./planning/ReleaseStrategyPage";
import BuildingLineCoordinatesPage from "./planning/BuildingLineCoordinatesPage";
import IssueTrackerPage from "./planning/IssueTrackerPage";
import CustomerMilestonesPage from "./planning/CustomerMilestonesPage";
import CostPage from "./planning/CostPage";
import BudgetPage from "./planning/BudgetPage";
import LaborCountView from "../views/labor/LaborCountView";
import PlanningReportsPage from "./planning/PlanningReportsPage";
import ProjectHealthPage from "./planning/ProjectHealthPage";
import PlanningActionsPage from "./planning/PlanningActionsPage";
import CustomTrackerPage from "./planning/CustomTrackerPage";
import { FinishingWorkspace } from "./execution/FinishingTracker";
import { useAuth } from "../context/AuthContext";

const PlanningPage = () => {
  const { projectId } = useParams();
  const pId = parseInt(projectId || "0");
  const { hasPermission } = useAuth();
  // projectId is available via useParams in child components if needed, or we can pass it down.
  // Ideally, we keep it here if we need to fetch project-wide planning settings.
  const [searchParams, setSearchParams] = useSearchParams();
  const currentView = searchParams.get("view") || (hasPermission("SCHEDULE.READ") ? "schedule" : "finishing");

  const setCurrentView = (view: string) => {
    window.dispatchEvent(new Event("setu-route-loading-start"));
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("view", view);
      if (view !== "gantt_version") {
        next.delete("versionId");
      }
      return next;
    });
  };

  const renderContent = () => {
    if (currentView !== "finishing" && !hasPermission("SCHEDULE.READ")) return <div className="p-8 text-error">You do not have permission to view this page.</div>;
    switch (currentView) {
      case "finishing":
        return <FinishingWorkspace key={pId} project={pId} />;
      case "schedule":
        return <SchedulePage />;
      case "matrix":
        return <PlanningMatrix />;
      case "mapper":
        return <ExecutionMapper />;
      case "schedules":
        return <WorkingScheduleList />;
      case "gantt_version":
        return <SchedulePage />;
      case "contracts":
        return <WorkDocManager projectId={pId} />;

      case "lookahead":
        return <LookAheadView />;
      case "micro_schedule":
        return <MicroSchedulePage />;
      case "temp_users":
        return <VendorUserManagementPage />;
      case "manpower":
        return <LaborCountView />;
      case "release_strategy":
        return <ReleaseStrategyPage />;
      case "building_lines":
        return <BuildingLineCoordinatesPage />;
      case "issue_tracker":
        return <IssueTrackerPage />;
      case "customer_milestones":
        return <CustomerMilestonesPage />;
      case "cost":
        return <CostPage />;
      case "budget":
        return <BudgetPage />;
      case "health":
        return <ProjectHealthPage />;
      case "planning_actions":
        return <PlanningActionsPage />;
      case "custom_trackers":
        return <CustomTrackerPage />;
      case "reports":
        return <PlanningReportsPage />;
      case "recovery":
        return (
          <div className="flex flex-col items-center justify-center h-64 text-text-muted">
            <CheckSquare size={48} className="text-gray-300 mb-4" />
            <h3 className="text-lg font-medium text-text-primary">
              Recovery Plans
            </h3>
            <p className="text-sm">Coming soon.</p>
          </div>
        );
      default:
        return (
          <div className="flex flex-col items-center justify-center h-64 text-text-muted">
            <Construction size={48} className="text-gray-300 mb-4" />
            <h3 className="text-lg font-medium text-text-primary">
              Work in Progress
            </h3>
            <p className="text-sm">
              This module ({currentView}) is currently under development.
            </p>
          </div>
        );
    }
  };

  return (
    <PlanningDashboard currentView={currentView} onViewChange={setCurrentView}>
      {renderContent()}
    </PlanningDashboard>
  );
};

export default PlanningPage;
