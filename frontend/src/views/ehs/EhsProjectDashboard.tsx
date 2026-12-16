import { useState, useEffect } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  LayoutDashboard,
  TrendingUp,
  Clock,
  ClipboardCheck,
  BookOpen,
  Scale,
  AlertOctagon,
  Hammer,
  Activity,
  Truck,
  UserCheck,
  Eye,
  FileText,
} from "lucide-react";
import api from "../../api/axios";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import ProjectRegisterReports, { canViewRegisterReports } from "../reports/ProjectRegisterReports";
import "./ehs-register-clean.css";

// Sub-views
import EhsOverview from "./subviews/EhsOverview";
import EhsPerformance from "./subviews/EhsPerformance";
import EhsSiteObservationPanel from "./subviews/EhsSiteObservationPanel";
import EhsManhours from "./subviews/EhsManhours";
import EhsInspection from "./subviews/EhsInspection";
import EhsTraining from "./subviews/EhsTraining";
import EhsLegalRegister from "./subviews/EhsLegalRegister";
import EhsMachinery from "./subviews/EhsMachinery";
import EhsIncident from "./subviews/EhsIncident";
import EhsVehicle from "./subviews/EhsVehicle";
import EhsCompetency from "./subviews/EhsCompetency";

const EhsProjectDashboard = () => {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const showReports = canViewRegisterReports("ehs", hasPermission);
  const { cleanDashboard: cleanEnabled } = useTheme();
  const [project, setProject] = useState<any>(null);
  const [activeTab, setActiveTab] = useState("overview");
  const [expiredComplianceCount, setExpiredComplianceCount] = useState(0);
  const cleanRegister = cleanEnabled && ["legal", "machinery", "vehicle", "competency"].includes(activeTab);

  useEffect(() => {
    const fetchProject = async () => {
      try {
        const response = await api.get(`/eps/${projectId}`);
        setProject(response.data);
      } catch (error) {
        console.error(error);
      }
    };
    fetchProject();
  }, [projectId]);

  // Check for expired legal compliances
  useEffect(() => {
    const checkCompliance = async () => {
      if (!projectId) return;
      try {
        const response = await api.get(`/ehs/${projectId}/legal`);
        const today = new Date();
        const expired = response.data.filter((item: any) => {
          if (!item.expiryDate) return false;
          return new Date(item.expiryDate) < today;
        }).length;
        setExpiredComplianceCount(expired);
      } catch (error) {
        console.error("Failed to fetch legal stats for alert", error);
      }
    };
    checkCompliance();
  }, [projectId, activeTab]); // Re-check when tab changes in case user updated something in Legal tab

  if (!project) return null;

  const tabs = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "observations", label: "Observations", icon: Eye },
    { id: "performance", label: "Performance", icon: TrendingUp },
    { id: "manhours", label: "Manhours", icon: Clock },
    { id: "inspection", label: "Inspection", icon: ClipboardCheck },
    { id: "training", label: "Training", icon: BookOpen },
    {
      id: "legal",
      label: "Legal",
      icon: Scale,
      alert: expiredComplianceCount > 0,
    },
    { id: "machinery", label: "Machinery", icon: Hammer },
    { id: "incidents", label: "Incidents", icon: Activity },
    { id: "vehicle", label: "Vehicle", icon: Truck },
    { id: "competency", label: "Competency", icon: UserCheck },
    ...(showReports ? [{ id: "reports", label: "Reports", icon: FileText }] : []),
  ];

  return (
    <div className={`ui-shell flex flex-col h-full${cleanRegister ? " ehs-register-clean" : ""}`}>
      {/* Header */}
      <div className="ui-page-header px-3 py-3 sm:px-6 sm:py-4">
        <div className="mb-4 flex min-w-0 items-center gap-3 sm:mb-6 sm:gap-4">
          <button
            onClick={() => navigate("/dashboard/eps")}
            className="p-2 hover:bg-surface-raised rounded-lg text-text-muted transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="ui-title truncate text-2xl sm:text-3xl">
              {project.name}
            </h1>
            <p className="ui-subtitle">Site Safety Management System</p>
          </div>
        </div>

        <div className="ui-tab-rail overflow-x-auto no-scrollbar">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`ui-tab whitespace-nowrap ${
                activeTab === tab.id ? "ui-tab-active" : ""
              }`}
            >
              <tab.icon className="w-4 h-4" />
              {tab.label}
              {tab.alert && <AlertOctagon className="w-4 h-4 text-red-400" />}
            </button>
          ))}
        </div>
      </div>

      {/* Content Area */}
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto min-w-0 max-w-[1600px] p-3 sm:p-6">
          {/* Global Alert for Expired Compliance */}
          {expiredComplianceCount > 0 && activeTab !== "overview" && (
            <div className="bg-error-muted border-l-4 border-error p-4 rounded-r-lg shadow-sm flex items-start gap-3 animate-in fade-in slide-in-from-top-2 mb-6">
              <AlertOctagon className="w-5 h-5 text-error mt-0.5" />
              <div>
                <h3 className="text-error font-bold">
                  Action Required: Expired Legal Compliances
                </h3>
                <p className="text-error text-sm mt-1">
                  There are{" "}
                  <span className="font-bold">{expiredComplianceCount}</span>{" "}
                  expired legal compliance items requiring immediate attention.
                  Please review the{" "}
                  <button
                    onClick={() => setActiveTab("legal")}
                    className="underline font-bold hover:opacity-85"
                  >
                    Legal Tab
                  </button>
                  .
                </p>
              </div>
            </div>
          )}

          {activeTab === "overview" && (
            <EhsOverview projectId={Number(projectId)} />
          )}
          {activeTab === "observations" && (
            <EhsSiteObservationPanel projectId={Number(projectId)} />
          )}
          {activeTab === "performance" && (
            <EhsPerformance projectId={Number(projectId)} />
          )}
          {activeTab === "manhours" && (
            <EhsManhours projectId={Number(projectId)} />
          )}
          {activeTab === "inspection" && (
            <EhsInspection projectId={Number(projectId)} />
          )}
          {activeTab === "training" && (
            <EhsTraining projectId={Number(projectId)} />
          )}
          {activeTab === "legal" && (
            <EhsLegalRegister projectId={Number(projectId)} />
          )}
          {activeTab === "machinery" && (
            <EhsMachinery projectId={Number(projectId)} />
          )}
          {activeTab === "incidents" && (
            <EhsIncident projectId={Number(projectId)} />
          )}
          {activeTab === "vehicle" && (
            <EhsVehicle projectId={Number(projectId)} />
          )}
          {activeTab === "competency" && (
            <EhsCompetency projectId={Number(projectId)} />
          )}
          {activeTab === "reports" && showReports && projectId && (
            <ProjectRegisterReports key={projectId} projectId={projectId} module="ehs" />
          )}
        </div>
      </div>
    </div>
  );
};

export default EhsProjectDashboard;
