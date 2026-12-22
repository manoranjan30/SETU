import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  GitBranch,
  PlayCircle,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import { useParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import "../admin/admin-clean.css";
import {
  type ApprovalContextDto,
  type ApproverMode,
  type ConditionOperator,
  type EligibleApproverDto,
  type ApprovalActorDirectory,
  type ReleaseStrategyConditionDto,
  type ReleaseStrategyDto,
  type ReleaseStrategyStepDto,
  releaseStrategyService,
} from "../../services/releaseStrategy.service";
import { PermissionCode } from "../../config/permissions";

const MODULE_OPTIONS = ["QUALITY", "PLANNING", "BOQ", "WORKORDER", "MICRO", "EXECUTION", "EHS", "DESIGN"];
const PROCESS_OPTIONS = [
  "RFI_APPROVAL",
  "INSPECTION_APPROVAL",
  "QA_QC_APPROVAL",
  "OBSERVATION_RECTIFICATION_APPROVAL",
  "MATERIAL_ITP_APPROVAL",
  "MATERIAL_TEST_RESULT_APPROVAL",
  "CARD_APPROVAL",
  "SNAG_RELEASE_APPROVAL",
  "MICRO_SCHEDULE_APPROVAL",
  "WORK_ORDER_RELEASE",
  "BOQ_CHANGE_APPROVAL",
  "LOOKAHEAD_RELEASE",
  "DOCUMENT_RELEASE",
];
const DOCUMENT_TYPES = [
  "FLOOR_RFI",
  "UNIT_RFI",
  "ROOM_RFI",
  "INSPECTION",
  "QA_QC_CHECKLIST",
  "OBSERVATION_RECTIFICATION",
  "MATERIAL_ITP_TEMPLATE",
  "MATERIAL_TEST_RESULT",
  "CONCRETE_POUR_CARD",
  "PRE_POUR_CLEARANCE",
  "SNAG_ROUND_RELEASE",
  "MICRO_SCHEDULE",
  "WORK_ORDER",
  "BOQ_CHANGE",
  "LOOKAHEAD",
  "DRAWING",
];
const PROCESS_DOCUMENT_TYPE: Record<string, string> = {
  MATERIAL_ITP_APPROVAL: "MATERIAL_ITP_TEMPLATE",
  MATERIAL_TEST_RESULT_APPROVAL: "MATERIAL_TEST_RESULT",
  SNAG_RELEASE_APPROVAL: "SNAG_ROUND_RELEASE",
};
const OPERATOR_OPTIONS: ConditionOperator[] = ["EQ", "NE", "IN", "NOT_IN", "GT", "GTE", "LT", "LTE", "BETWEEN", "EXISTS", "NOT_EXISTS"];
const APPROVER_MODES: ApproverMode[] = ["USER", "PROJECT_ROLE"];
const SNAG_RELEASE_PROCESS_CODE = "SNAG_RELEASE_APPROVAL";
const SNAG_RELEASE_DOCUMENT_TYPE = "SNAG_ROUND_RELEASE";

const createDefaultApprovalStep = (index = 0): ReleaseStrategyStepDto => ({
  levelNo: index + 1,
  stepName: `Level ${index + 1} Approval`,
  approverMode: "PROJECT_ROLE",
  roleId: null,
  userId: null,
  userIds: [],
  minApprovalsRequired: 1,
  canDelegate: false,
  escalationDays: null,
  sequence: index + 1,
});

const normalizeStrategyForProcess = (
  strategy: ReleaseStrategyDto,
): ReleaseStrategyDto => {
  if (strategy.processCode !== SNAG_RELEASE_PROCESS_CODE) {
    return strategy;
  }

  const steps = strategy.steps?.length
    ? strategy.steps
    : [createDefaultApprovalStep(0)];

  return {
    ...strategy,
    moduleCode: "QUALITY",
    documentType: SNAG_RELEASE_DOCUMENT_TYPE,
    steps: steps.map((step, index) => {
      const normalizedStepName = step.stepName?.trim();
      return {
        ...step,
        stepName:
          !normalizedStepName || /^Level\s+\d+\s+Approval$/i.test(normalizedStepName)
            ? `Snag Verifier Level ${index + 1}`
            : normalizedStepName,
        levelNo: index + 1,
        sequence: index + 1,
      };
    }),
  };
};

const blankStrategy = (): ReleaseStrategyDto => ({
  name: "",
  moduleCode: "QUALITY",
  processCode: "RFI_APPROVAL",
  documentType: "FLOOR_RFI",
  priority: 100,
  status: "DRAFT",
  version: 1,
  isDefault: false,
  restartPolicy: "RESTART_FROM_LEVEL_1",
  description: "",
  conditions: [],
  steps: [createDefaultApprovalStep(0)],
});

const statusBadge: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700",
  ACTIVE: "bg-success-muted text-emerald-700",
  INACTIVE: "bg-warning-muted text-amber-700",
  ARCHIVED: "bg-surface-raised text-text-muted",
};

const getSimulationState = (result: any) => {
  if (!result) return null;
  if (!result.matched) {
    return {
      label: "No matching strategy",
      className: "border-amber-200 bg-warning-muted text-amber-900",
    };
  }
  const hasUnresolved = (result.resolvedSteps || []).some(
    (step: any) => (step.approvers || []).filter((actor: any) => actor.userId > 0).length < (step.minApprovalsRequired || 1),
  );
  if (hasUnresolved) {
    return {
      label: "Unresolved approvals",
      className: "border-blue-200 bg-blue-50 text-blue-900",
    };
  }
  return {
    label: "Fully resolved",
    className: "border-emerald-200 bg-emerald-50 text-emerald-900",
  };
};

const getStepApprovers = (step: ReleaseStrategyStepDto, actors: EligibleApproverDto[], strategy: ReleaseStrategyDto) => {
  const requiredByProcess: Record<string, string[]> = {
    RFI_APPROVAL: ["QUALITY.INSPECTION.STAGE_APPROVE", "QUALITY.INSPECTION.FINAL_APPROVE"],
    QA_QC_APPROVAL: ["QUALITY.INSPECTION.STAGE_APPROVE", "QUALITY.INSPECTION.FINAL_APPROVE"],
    INSPECTION_APPROVAL: ["QUALITY.INSPECTION.STAGE_APPROVE", "QUALITY.INSPECTION.FINAL_APPROVE"],
    SNAG_RELEASE_APPROVAL: ["QUALITY.SNAG.APPROVE"],
    MATERIAL_ITP_APPROVAL: ["QUALITY.MATERIAL_ITP.APPROVE"],
    MATERIAL_TEST_RESULT_APPROVAL: ["QUALITY.MATERIAL_TEST.APPROVE"],
    CARD_APPROVAL: strategy.documentType === "CONCRETE_POUR_CARD" ? ["QUALITY.POUR_CARD.APPROVE"] : strategy.documentType === "PRE_POUR_CLEARANCE" ? ["QUALITY.POUR_CLEARANCE.APPROVE"] : ["QUALITY.POUR_CARD.APPROVE", "QUALITY.POUR_CLEARANCE.APPROVE"],
  };
  const required = requiredByProcess[strategy.processCode] || [];
  const selected = step.userIds?.length ? step.userIds : step.userId ? [step.userId] : [];
  return actors.filter((actor) => actor.userId > 0 &&
    (step.approverMode === "USER" ? selected.includes(actor.userId) : actor.projectRoleIds.includes(step.roleId ?? -1)) &&
    (actor.sourceType !== "TEMP_VENDOR" || required.every((code) => actor.vendorPermissions?.includes(code))));
};

const getSimulationStepRuntimeView = (
  step: any,
  index: number,
  resolvedSteps: any[],
) => {
  const approvers = (step.approvers || []).filter((actor: any) => actor.userId > 0);
  if (approvers.length < (step.minApprovalsRequired || 1)) {
    return {
      label: "Unresolved",
      className: "bg-surface-raised text-text-secondary",
      description:
        step.resolutionIssue || "Not enough eligible project approvers for this level.",
    };
  }
  if (index === 0) {
    return {
      label: "Actionable Now",
      className: "bg-emerald-100 text-emerald-700",
      description: `Approval can start at workflow level ${step.levelNo}.`,
    };
  }
  const previousStep = resolvedSteps[index - 1];
  return {
    label: "Assigned Later",
    className: "bg-blue-100 text-blue-700",
    description: `Waiting for level ${previousStep?.levelNo || index} to complete before level ${step.levelNo} can activate.`,
  };
};

export default function ReleaseStrategyPage() {
  const { cleanDashboard: cleanEnabled } = useTheme();
  const { projectId } = useParams();
  const pId = Number(projectId);
  const { hasPermission } = useAuth();
  const canWrite = hasPermission(PermissionCode.RELEASE_STRATEGY_WRITE);
  const canActivate = hasPermission(PermissionCode.RELEASE_STRATEGY_ACTIVATE);
  const canSimulate = hasPermission(PermissionCode.RELEASE_STRATEGY_SIMULATE);

  const [strategies, setStrategies] = useState<ReleaseStrategyDto[]>([]);
  const [actors, setActors] = useState<EligibleApproverDto[]>([]);
  const [directoryRoles, setDirectoryRoles] = useState<ApprovalActorDirectory["roles"]>([]);
  const [diagnostics, setDiagnostics] = useState<ApprovalActorDirectory["diagnostics"]>([]);
  const [conflicts, setConflicts] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [form, setForm] = useState<ReleaseStrategyDto>(blankStrategy());
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [simulation, setSimulation] = useState<ApprovalContextDto>({
    projectId: pId,
    moduleCode: "QUALITY",
    processCode: "RFI_APPROVAL",
    documentType: "FLOOR_RFI",
    documentId: null,
    initiatorUserId: null,
    amount: null,
    epsNodeId: null,
    vendorId: null,
    workOrderId: null,
    initiatorRoleId: null,
    extraAttributes: {},
  });
  const [simulationResult, setSimulationResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const isSnagReleaseProcess = form.processCode === SNAG_RELEASE_PROCESS_CODE;

  const loadAll = async () => {
    if (!pId) return;
    setLoading(true);
    try {
      const [strategyList, actorList, conflictList] = await Promise.all([
        releaseStrategyService.list(pId),
        releaseStrategyService.getActorDirectory(pId),
        releaseStrategyService.getConflicts(pId),
      ]);
      setStrategies(strategyList);
      setActors(actorList.actors);
      setDirectoryRoles(actorList.roles);
      setDiagnostics(actorList.diagnostics);
      setConflicts(conflictList);
      if (strategyList.length > 0 && !selectedId) {
        void selectStrategy(strategyList[0]);
      }
    } catch (error) {
      console.error("Failed to load release strategy data", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [pId]);

  const selectStrategy = async (strategy: ReleaseStrategyDto) => {
    if (!strategy.id) return;
    const detail = await releaseStrategyService.get(pId, strategy.id);
    setSelectedId(detail.id || null);
    setForm(normalizeStrategyForProcess({
      ...detail,
      conditions: (detail.conditions || []).map((condition, index) => ({
        ...condition,
        sequence: condition.sequence ?? index + 1,
      })),
      steps: (detail.steps || []).map((step, index) => ({
        ...step,
        userIds: step.userIds || (step.userId ? [step.userId] : []),
        levelNo: step.levelNo ?? index + 1,
        sequence: step.sequence ?? index + 1,
      })),
    }));
    setSimulation((prev) => ({
      ...prev,
      projectId: pId,
      moduleCode:
        detail.processCode === SNAG_RELEASE_PROCESS_CODE
          ? "QUALITY"
          : detail.moduleCode,
      processCode: detail.processCode,
      documentType:
        detail.processCode === SNAG_RELEASE_PROCESS_CODE
          ? SNAG_RELEASE_DOCUMENT_TYPE
          : detail.documentType || "",
    }));
  };

  const filteredStrategies = useMemo(
    () =>
      strategies.filter((strategy) => {
        if (statusFilter && strategy.status !== statusFilter) return false;
        if (!search.trim()) return true;
        const needle = search.toLowerCase();
        return [strategy.name, strategy.moduleCode, strategy.processCode, strategy.documentType]
          .join(" ")
          .toLowerCase()
          .includes(needle);
      }),
    [search, statusFilter, strategies],
  );

  const roleOptions = directoryRoles;

  const readiness = useMemo(() => {
    return [
      { label: "Strategy name entered", ok: !!form.name.trim() },
      { label: "At least one approval level", ok: !!form.steps?.length },
      {
        label: "Snag release supports one or more verifier levels",
        ok:
          form.processCode !== SNAG_RELEASE_PROCESS_CODE ||
          (form.steps || []).length >= 1,
      },
      {
        label: "All steps have assignee definitions",
        ok: (form.steps || []).every((step) =>
          step.approverMode === "USER"
            ? !!(step.userIds || []).length || !!step.userId
            : !!step.roleId,
        ),
      },
      {
        label: "Every step has enough eligible approvers",
        ok: (form.steps || []).every((step) => getStepApprovers(step, actors, form).length >= (step.minApprovalsRequired || 1)),
      },
      {
        label: "No active conflict blocks this strategy",
        ok:
          !form.id ||
          !conflicts.some((conflict) => conflict.strategyIds.includes(form.id)),
      },
    ];
  }, [actors, conflicts, form]);

  const updateCondition = (index: number, patch: Partial<ReleaseStrategyConditionDto>) => {
    setForm((prev) => ({
      ...prev,
      conditions: (prev.conditions || []).map((condition, currentIndex) =>
        currentIndex === index ? { ...condition, ...patch } : condition,
      ),
    }));
  };

  const updateStep = (index: number, patch: Partial<ReleaseStrategyStepDto>) => {
    setForm((prev) => ({
      ...prev,
      steps: (prev.steps || []).map((step, currentIndex) =>
        currentIndex === index ? { ...step, ...patch } : step,
      ),
    }));
  };

  const updateProcess = (processCode: string) => {
    setForm((prev) =>
      normalizeStrategyForProcess({
        ...prev,
        processCode,
        moduleCode:
          processCode.startsWith("MATERIAL_") || processCode === SNAG_RELEASE_PROCESS_CODE
            ? "QUALITY"
            : prev.moduleCode,
        documentType: PROCESS_DOCUMENT_TYPE[processCode] || prev.documentType,
      }),
    );
    setSimulation((prev) => ({
      ...prev,
      moduleCode:
        processCode.startsWith("MATERIAL_") || processCode === SNAG_RELEASE_PROCESS_CODE
          ? "QUALITY"
          : prev.moduleCode,
      processCode,
      documentType: PROCESS_DOCUMENT_TYPE[processCode] || prev.documentType,
    }));
  };

  const saveStrategy = async () => {
    try {
      const normalizedForm = normalizeStrategyForProcess(form);
      const payload: ReleaseStrategyDto = {
        ...normalizedForm,
        priority: Number(form.priority || 0),
        conditions: (normalizedForm.conditions || []).map((condition, index) => ({
          ...condition,
          sequence: index + 1,
        })),
        steps: (normalizedForm.steps || []).map((step, index) => ({
          ...step,
          userIds:
            step.approverMode === "USER"
              ? Array.from(
                  new Set(
                    (step.userIds || [])
                      .map((userId) => Number(userId))
                      .filter((userId) => Number.isFinite(userId) && userId > 0),
                  ),
                )
              : [],
          userId:
            step.approverMode === "USER"
              ? (
                  step.userIds?.length
                    ? step.userIds
                    : step.userId
                      ? [step.userId]
                      : []
                ).find(Boolean) || null
              : null,
          roleId: step.approverMode === "PROJECT_ROLE" ? step.roleId : null,
          levelNo: index + 1,
          sequence: index + 1,
        })),
      };
      const saved = form.id
        ? await releaseStrategyService.update(pId, form.id, payload)
        : await releaseStrategyService.create(pId, payload);
      await loadAll();
      if (saved.id) {
        await selectStrategy(saved);
      }
      alert("Release strategy saved.");
    } catch (error: any) {
      alert(error.response?.data?.message || "Failed to save release strategy.");
    }
  };

  const runSimulation = async () => {
    if (!form.id) return;
    try {
      const result = await releaseStrategyService.simulate(pId, form.id, simulation);
      setSimulationResult(result);
    } catch (error: any) {
      alert(error.response?.data?.message || "Simulation failed.");
    }
  };

  const activeConflict = conflicts.find(
    (conflict) => form.id && conflict.strategyIds.includes(form.id),
  );
  const simulationState = getSimulationState(simulationResult);

  return (
    <div className={`grid h-full grid-cols-12 gap-4 p-4${cleanEnabled ? " admin-clean admin-clean-strategy" : ""}`}>
      <section className="admin-strategy-list col-span-12 rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm xl:col-span-2">
        <div className="admin-clean-toolbar mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-text-primary">Release Strategies</h2>
            <p className="text-sm text-text-muted">Project-scoped approval strategy master</p>
          </div>
          {canWrite && (
            <button
              onClick={() => {
                setSelectedId(null);
                setForm(blankStrategy());
                setSimulationResult(null);
              }}
              className="flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm font-medium text-white"
            >
              <Plus className="h-4 w-4" /> New
            </button>
          )}
        </div>

        <div className="admin-strategy-filter mb-3 flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-text-disabled" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search strategy"
              aria-label="Search strategy"
              className="w-full rounded-lg border border-border-default bg-surface-base py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={statusFilter}
            aria-label="Filter strategy status"
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-border-default bg-surface-base px-3 py-2 text-sm"
          >
            <option value="">All</option>
            <option value="DRAFT">Draft</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </div>

        <div className="max-h-[65vh] space-y-2 overflow-y-auto pr-1">
          {filteredStrategies.map((strategy) => (
            <button
              key={strategy.id}
              aria-pressed={selectedId === strategy.id}
              onClick={() => void selectStrategy(strategy)}
              className={`w-full rounded-xl border p-3 text-left transition-colors ${
                selectedId === strategy.id
                  ? "border-secondary bg-secondary-muted"
                  : "border-border-default bg-surface-base hover:border-secondary"
              }`}
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="font-semibold text-text-primary">{strategy.name}</div>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge[strategy.status || "DRAFT"]}`}>
                  {strategy.status}
                </span>
              </div>
              <div className="text-xs text-text-muted">
                {strategy.moduleCode} / {strategy.processCode}
              </div>
              <div className="mt-1 text-xs text-text-disabled">
                Priority {strategy.priority} • V{strategy.version || 1}
              </div>
            </button>
          ))}
          {!loading && filteredStrategies.length === 0 && (
            <div className="rounded-xl border border-dashed border-border-default p-4 text-sm text-text-muted">
              No strategies found for this project.
            </div>
          )}
        </div>
      </section>

      <section className="col-span-12 space-y-4 xl:col-span-7">
        <div className="rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm">
          <div className="admin-clean-toolbar mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-text-primary">Strategy Builder</h2>
              <p className="text-sm text-text-muted">
                Sequential release strategy with condition matching
              </p>
            </div>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                <button onClick={() => void saveStrategy()} className="flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm font-medium text-white">
                  <Save className="h-4 w-4" /> Save
                </button>
                {form.id && (
                  <>
                    <button
                      onClick={async () => {
                        await releaseStrategyService.clone(pId, form.id!);
                        await loadAll();
                      }}
                      className="flex items-center gap-2 rounded-lg border border-border-default px-3 py-2 text-sm"
                    >
                      <Copy className="h-4 w-4" /> Clone
                    </button>
                    {canActivate && (
                      <button
                        onClick={async () => {
                          try {
                            if (form.status === "ACTIVE") {
                              await releaseStrategyService.deactivate(pId, form.id!);
                            } else {
                              await releaseStrategyService.activate(pId, form.id!);
                            }
                            await loadAll();
                            await selectStrategy({ ...form, id: form.id });
                          } catch (error: any) {
                            alert(error.response?.data?.message || "Activation update failed.");
                          }
                        }}
                        className="flex items-center gap-2 rounded-lg border border-primary px-3 py-2 text-sm text-primary"
                      >
                        <PlayCircle className="h-4 w-4" />
                        {form.status === "ACTIVE" ? "Deactivate" : "Activate"}
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        if (!confirm("Delete this release strategy?")) return;
                        await releaseStrategyService.remove(pId, form.id!);
                        setSelectedId(null);
                        setForm(blankStrategy());
                        await loadAll();
                      }}
                      className="flex items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm text-error"
                    >
                      <Trash2 className="h-4 w-4" /> Delete
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm">
              <span className="mb-1 block font-medium text-text-secondary">Name</span>
              <input value={form.name} onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))} className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2" />
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium text-text-secondary">Priority</span>
              <input type="number" value={form.priority ?? 100} onChange={(e) => setForm((prev) => ({ ...prev, priority: Number(e.target.value) }))} className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2" />
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium text-text-secondary">Module</span>
              <select
                value={form.moduleCode}
                onChange={(e) => setForm((prev) => ({ ...prev, moduleCode: e.target.value }))}
                disabled={isSnagReleaseProcess}
                className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2 disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-text-muted"
              >
                {MODULE_OPTIONS.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
              {isSnagReleaseProcess && (
                <span className="mt-1 block text-xs text-text-muted">
                  Snag release always resolves inside the Quality module.
                </span>
              )}
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium text-text-secondary">Process</span>
              <select value={form.processCode} onChange={(e) => updateProcess(e.target.value)} className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2">
                {PROCESS_OPTIONS.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
              {isSnagReleaseProcess && (
                <span className="mt-1 block text-xs text-text-muted">
                  This one strategy governs release from De-snag 1, 2, and 3 into the next snag stage or final handover.
                </span>
              )}
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium text-text-secondary">Document Type</span>
              <select
                value={form.documentType || ""}
                onChange={(e) => setForm((prev) => ({ ...prev, documentType: e.target.value }))}
                disabled={isSnagReleaseProcess}
                className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2 disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-text-muted"
              >
                <option value="">Any</option>
                {DOCUMENT_TYPES.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </select>
              {isSnagReleaseProcess && (
                <span className="mt-1 block text-xs text-text-muted">
                  Snag release uses the fixed document type {SNAG_RELEASE_DOCUMENT_TYPE}.
                </span>
              )}
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium text-text-secondary">Restart Policy</span>
              <select value={form.restartPolicy} onChange={(e) => setForm((prev) => ({ ...prev, restartPolicy: e.target.value as ReleaseStrategyDto["restartPolicy"] }))} className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2">
                <option value="RESTART_FROM_LEVEL_1">Restart From Level 1</option>
                <option value="NO_RESTART">No Restart</option>
              </select>
            </label>
          </div>

          <label className="mt-3 block text-sm">
            <span className="mb-1 block font-medium text-text-secondary">Description</span>
            <textarea value={form.description || ""} onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))} rows={3} className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2" />
          </label>

          <div className="mt-4 flex items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.isDefault || false} onChange={(e) => setForm((prev) => ({ ...prev, isDefault: e.target.checked }))} />
              Default strategy for unmatched documents
            </label>
            {activeConflict && (
              <span className="rounded-lg bg-error-muted px-3 py-1 text-xs text-error">
                Conflict: {activeConflict.reason}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-base font-bold text-text-primary">Condition Rules</h3>
            {canWrite && (
              <button
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    conditions: [
                      ...(prev.conditions || []),
                      {
                        fieldKey: "amount",
                        operator: "BETWEEN",
                        valueFrom: "",
                        valueTo: "",
                        sequence: (prev.conditions?.length || 0) + 1,
                      },
                    ],
                  }))
                }
                className="rounded-lg border border-border-default px-3 py-2 text-sm"
              >
                + Add Condition
              </button>
            )}
          </div>
          <div className="space-y-3">
            {(form.conditions || []).map((condition, index) => (
              <div
                key={`${condition.fieldKey}-${index}`}
                className="grid gap-2 rounded-xl border border-border-subtle bg-surface-base p-3 md:grid-cols-5"
              >
                <input
                  value={condition.fieldKey}
                  onChange={(e) => updateCondition(index, { fieldKey: e.target.value })}
                  placeholder="fieldKey"
                  className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                />
                <select
                  value={condition.operator}
                  onChange={(e) =>
                    updateCondition(index, { operator: e.target.value as ConditionOperator })
                  }
                  className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                >
                  {OPERATOR_OPTIONS.map((operator) => (
                    <option key={operator} value={operator}>
                      {operator}
                    </option>
                  ))}
                </select>
                <input
                  value={condition.valueFrom || ""}
                  onChange={(e) => updateCondition(index, { valueFrom: e.target.value })}
                  placeholder="valueFrom"
                  className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                />
                <input
                  value={condition.valueTo || ""}
                  onChange={(e) => updateCondition(index, { valueTo: e.target.value })}
                  placeholder="valueTo"
                  className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                />
                <button
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      conditions: (prev.conditions || []).filter(
                        (_, currentIndex) => currentIndex !== index,
                      ),
                    }))
                  }
                  className="rounded-lg border border-red-200 px-3 py-2 text-sm text-error"
                >
                  Remove
                </button>
              </div>
            ))}
            {(form.conditions || []).length === 0 && (
              <div className="rounded-xl border border-dashed border-border-default p-3 text-sm text-text-muted">
                No condition rules. This strategy will match by scope only.
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-base font-bold text-text-primary">Approval Levels</h3>
            {canWrite && (
              <button
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    steps: [
                      ...(prev.steps || []),
                      createDefaultApprovalStep(prev.steps?.length || 0),
                    ],
                  }))
                }
                className="rounded-lg border border-border-default px-3 py-2 text-sm"
              >
                + Add Level
              </button>
            )}
          </div>
          {isSnagReleaseProcess && (
            <div className="mb-3 rounded-xl border border-secondary/20 bg-secondary-muted px-3 py-2 text-sm text-text-secondary">
              Add one verifier level for each checker layer inside every snag stage. Example: Level 1 Contractor QC, Level 2 Client Engineer / PL / PHL Engineer. The snag module opens the next level only after the current level is closed with signature.
            </div>
          )}
          <div className="space-y-3">
            {(form.steps || []).map((step, index) => {
              const selectedUserIds = step.userIds || (step.userId ? [step.userId] : []);
              const stepApprovers = getStepApprovers(step, actors, form);

              return (
                <div
                  key={`${step.stepName}-${index}`}
                  className="rounded-xl border border-border-subtle bg-surface-base p-3"
                >
                  <div className="mb-2 flex items-center justify-between">
                    <div className="font-semibold text-text-primary">
                      Level {index + 1}
                    </div>
                    <button
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          steps: (prev.steps || []).filter(
                            (_, currentIndex) => currentIndex !== index,
                          ),
                        }))
                      }
                      disabled={(form.steps || []).length <= 1}
                      className="text-sm text-error"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <input
                      value={step.stepName}
                      onChange={(e) => updateStep(index, { stepName: e.target.value })}
                      placeholder="Step name"
                      className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                    />
                    <select
                      value={step.approverMode}
                      onChange={(e) =>
                        updateStep(index, {
                          approverMode: e.target.value as ApproverMode,
                          userId: null,
                          userIds: [],
                          roleId: null,
                        })
                      }
                      className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                    >
                      {APPROVER_MODES.map((mode) => (
                        <option key={mode} value={mode}>
                          {mode}
                        </option>
                      ))}
                    </select>
                    {step.approverMode === "USER" ? (
                      <select
                        multiple
                        value={selectedUserIds.map(String)}
                        onChange={(e) => {
                          const userIds = Array.from(e.target.selectedOptions)
                            .map((option) => Number(option.value))
                            .filter((userId) => Number.isFinite(userId) && userId > 0);
                          updateStep(index, {
                            userIds,
                            userId: userIds[0] || null,
                            minApprovalsRequired: Math.min(
                              step.minApprovalsRequired || 1,
                              Math.max(userIds.length, 1),
                            ),
                          });
                        }}
                        className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                        size={Math.min(Math.max(actors.length, 3), 6)}
                      >
                        {actors.map((actor) => (
                          <option key={actor.userId} value={actor.userId}>
                            {actor.displayName} - {actor.companyLabel} - {actor.primaryRoleLabel || actor.sourceType}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        value={step.roleId || ""}
                        onChange={(e) =>
                          updateStep(index, { roleId: Number(e.target.value) || null })
                        }
                        className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                      >
                        <option value="">Select project role</option>
                        {step.roleId && !roleOptions.some((role) => role.id === step.roleId) && (
                          <option value={step.roleId}>Unavailable role #{step.roleId}</option>
                        )}
                        {roleOptions.map((role) => (
                          <option key={role.id} value={role.id}>
                            {role.displayName}
                          </option>
                        ))}
                      </select>
                    )}
                    <input
                      type="number"
                      value={step.minApprovalsRequired || 1}
                      onChange={(e) =>
                        updateStep(index, {
                          minApprovalsRequired: Number(e.target.value) || 1,
                        })
                      }
                      placeholder="Min approvals"
                      className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                    />
                    <input
                      type="number"
                      value={step.escalationDays || ""}
                      onChange={(e) =>
                        updateStep(index, {
                          escalationDays: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                      placeholder="Escalation days"
                      className="rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm"
                    />
                    <label className="flex items-center gap-2 rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        checked={step.canDelegate || false}
                        onChange={(e) => updateStep(index, { canDelegate: e.target.checked })}
                      />
                      Can delegate
                    </label>
                  </div>
                  <div className="mt-2 text-xs text-text-muted">
                    Resolved approvers:{" "}
                    {stepApprovers.length > 0
                      ? stepApprovers
                          .map(
                            (actor) =>
                              `${actor.displayName} (${actor.companyLabel}${actor.primaryRoleLabel ? ` - ${actor.primaryRoleLabel}` : ""})`,
                          )
                          .join(", ")
                      : "No eligible project actor resolved. Check template, vendor approval level and permissions."}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="col-span-12 space-y-4 xl:col-span-3">
        <div className="rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" />
            <h3 className="text-base font-bold text-text-primary">Actor Directory</h3>
          </div>
          <div className="max-h-[240px] space-y-2 overflow-y-auto pr-1 text-sm">
            {actors.map((actor) => (
              <div
                key={`${actor.userId}-${actor.sourceType}`}
                className="rounded-xl border border-border-subtle bg-surface-base p-3"
              >
                <div className="font-medium text-text-primary">{actor.displayName}</div>
                <div className="text-xs text-text-muted">
                  {actor.sourceType} • Roles:{" "}
                  {(actor.projectRoleNames || []).join(", ") || actor.primaryRoleLabel || "None"}
                </div>
                {actor.vendorId && (
                  <div className="mt-1 text-xs text-text-disabled">
                    Vendor #{actor.vendorId} • WO #{actor.workOrderId}
                  </div>
                )}
              </div>
            ))}
          </div>
          {diagnostics.length > 0 && (
            <details className="mt-3 text-xs text-text-secondary">
              <summary className="cursor-pointer font-medium">Vendor assignment diagnostics ({diagnostics.length})</summary>
              {diagnostics.map((item) => <div className="mt-2" key={item.userId}>{item.displayName} (Vendor Approver {item.vendorRoleLevel}): {item.reason}</div>)}
            </details>
          )}
        </div>

        <div className="rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-secondary" />
            <h3 className="text-base font-bold text-text-primary">Readiness</h3>
          </div>
          <div className="space-y-2 text-sm">
            {readiness.map((item) => (
              <div key={item.label} className="flex items-center gap-2">
                {item.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-success" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-warning" />
                )}
                <span className={item.ok ? "text-text-primary" : "text-text-muted"}>
                  {item.label}
                </span>
              </div>
            ))}
            {conflicts.length > 0 && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-warning-muted p-3 text-xs text-amber-900">
                {conflicts.length} active conflict set(s) detected for this project.
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-primary" />
            <h3 className="text-base font-bold text-text-primary">Simulation</h3>
          </div>
          <div className="space-y-2 text-sm">
            <select
              value={simulation.moduleCode}
              onChange={(e) =>
                setSimulation((prev) => ({ ...prev, moduleCode: e.target.value }))
              }
              className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2"
            >
              {MODULE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
            <select
              value={simulation.processCode}
              onChange={(e) =>
                setSimulation((prev) => ({ ...prev, processCode: e.target.value }))
              }
              className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2"
            >
              {PROCESS_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
            <input
              type="number"
              value={simulation.amount ?? ""}
              onChange={(e) =>
                setSimulation((prev) => ({
                  ...prev,
                  amount: e.target.value ? Number(e.target.value) : null,
                }))
              }
              placeholder="Amount"
              className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2"
            />
            <input
              type="number"
              value={simulation.vendorId ?? ""}
              onChange={(e) =>
                setSimulation((prev) => ({
                  ...prev,
                  vendorId: e.target.value ? Number(e.target.value) : null,
                }))
              }
              placeholder="Vendor Id"
              className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2"
            />
            <input
              type="number"
              value={simulation.workOrderId ?? ""}
              onChange={(e) =>
                setSimulation((prev) => ({
                  ...prev,
                  workOrderId: e.target.value ? Number(e.target.value) : null,
                }))
              }
              placeholder="Work Order Id"
              className="w-full rounded-lg border border-border-default bg-surface-base px-3 py-2"
            />
            <button
              onClick={() => void runSimulation()}
              disabled={!form.id || !canSimulate}
              className="w-full rounded-lg bg-secondary px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Run Simulation
            </button>
            {simulationResult && simulationState && (
              <div className="rounded-xl border border-border-subtle bg-surface-base p-3 text-xs text-text-secondary">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-text-primary">
                      {simulationResult.strategyName || "Strategy simulation"}
                    </div>
                    <div className="mt-1 text-[11px] text-text-muted">
                      Steps resolved: {simulationResult.resolvedSteps?.length || 0}
                    </div>
                  </div>
                  <span
                    className={`rounded-full border px-2.5 py-1 font-semibold ${simulationState.className}`}
                  >
                    {simulationState.label}
                  </span>
                </div>
                {!simulationResult.matched &&
                (simulationResult.unmatchedConditions?.length || 0) > 0 ? (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-warning-muted px-3 py-2 text-[11px] text-amber-900">
                    <div className="font-semibold">Unmatched conditions</div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {simulationResult.unmatchedConditions.map(
                        (condition: any, index: number) => (
                          <span
                            key={`${condition.fieldKey || "condition"}-${index}`}
                            className="rounded-full bg-white/70 px-2 py-0.5"
                          >
                            {condition.fieldKey} {condition.operator}
                          </span>
                        ),
                      )}
                    </div>
                  </div>
                ) : null}
                <div className="mt-3 space-y-2">
                  {(simulationResult.resolvedSteps || []).map((step: any, index: number, steps: any[]) => {
                    const approverNames = (step.approvers || []).filter((actor: any) => actor.userId > 0).map(
                      (actor: any) => actor.displayName,
                    );
                    const runtimeView = getSimulationStepRuntimeView(step, index, steps);
                    return (
                      <div
                        key={`${step.levelNo}-${step.stepName}`}
                        className="rounded-lg border border-border-default bg-surface-card px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-semibold text-text-primary">
                            Level {step.levelNo}: {step.stepName}
                          </div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${runtimeView.className}`}
                          >
                            {runtimeView.label}
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-text-muted">
                          Mode: {step.approverMode} | Minimum approvals:{" "}
                          {step.minApprovalsRequired || 1} | Delegate:{" "}
                          {step.canDelegate ? "Yes" : "No"}
                        </div>
                        <div className="mt-2 text-[11px] font-medium text-text-primary">
                          {runtimeView.description}
                        </div>
                        <div className="mt-2 text-[11px] text-text-secondary">
                          {approverNames.length > 0
                            ? approverNames.join(", ")
                            : "No eligible project actor resolved for this level."}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {false && simulationResult && (
              <div className="rounded-xl border border-border-subtle bg-surface-base p-3 text-xs text-text-secondary">
                <div className="font-semibold text-text-primary">
                  {simulationResult.matched ? "Matched" : "Not matched"}
                </div>
                <div className="mt-1">
                  Steps resolved: {simulationResult.resolvedSteps?.length || 0}
                </div>
                {simulationResult.resolvedSteps?.map((step: any) => (
                  <div key={`${step.levelNo}-${step.stepName}`} className="mt-2">
                    Level {step.levelNo}: {step.stepName} —{" "}
                    {(step.approvers || [])
                      .map((actor: any) => actor.displayName)
                      .join(", ") || "No approver"}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
