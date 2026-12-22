import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import api from "../../api/axios";
import {
  aiInsightsService,
  type AiModelConfig,
} from "../../services/aiInsights.service";

type Job = {
  job: string;
  modelConfigId: number | null;
  enabled: boolean;
  maxRows: number;
  maxCandidates: number;
  maxInputChars: number;
  maxOutputTokens: number;
  reasoningMode?: "auto" | "off" | "low" | "high" | "provider";
  useProjectReferences?: boolean;
};
export default function AiJobRouting() {
  const [jobs, setJobs] = useState<Job[]>([]),
    [models, setModels] = useState<AiModelConfig[]>([]),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([
      api.get("/ai-insights/admin/jobs"),
      aiInsightsService.listModelConfigs(),
    ])
      .then(([r, m]) => {
        setJobs(r.data);
        setModels(m);
      })
      .catch(() => setMessage("Unable to load job configuration."));
  }, []);
  const save = async (job: Job) => {
    setBusy(true);
    try {
      const { job: name, ...config } = job;
      const { data } = await api.put(`/ai-insights/admin/jobs/${name}`, config);
      setJobs((old) =>
        old.map((j) => (j.job === name ? { job: name, ...data } : j)),
      );
      setMessage(
        `${name === "WO_MAPPING" ? "WO mapping" : "Insights"} saved: ${data.maxRows} rows, ${data.maxOutputTokens} output tokens.`,
      );
      window.dispatchEvent(new Event("setu-ai-job-saved"));
    } catch (e) {
      setMessage(
        (e as { response?: { data?: { message?: string } } }).response?.data
          ?.message || "Unable to save job configuration.",
      );
    } finally {
      setBusy(false);
    }
  };
  const patch = (job: string, value: Partial<Job>) =>
    setJobs((old) => old.map((j) => (j.job === job ? { ...j, ...value } : j)));
  return (
    <div className="space-y-4 text-text-primary">
      {message && (
        <p role="status" className="text-sm text-text-secondary">
          {message}
        </p>
      )}
      {jobs.map((j) => (
        <section
          key={j.job}
          className="border border-border-default bg-surface-card rounded-md p-4"
        >
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="font-semibold">
              {j.job === "WO_MAPPING"
                ? "WO quantity mapping"
                : "Executive insights"}
            </h2>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={j.enabled}
                onChange={(e) => patch(j.job, { enabled: e.target.checked })}
              />{" "}
              Enabled
            </label>
          </div>
          <label className="block text-sm">
            Provider / model
            <select
              className="block w-full mt-1 bg-surface-base border border-border-default rounded p-2"
              value={j.modelConfigId ?? ""}
              onChange={(e) =>
                patch(j.job, { modelConfigId: Number(e.target.value) || null })
              }
            >
              <option value="">
                {j.job === "INSIGHTS"
                  ? "Existing active/fallback routing"
                  : "Select dedicated model"}
              </option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label || m.model} ({m.provider})
                </option>
              ))}
            </select>
          </label>
          {j.job === "WO_MAPPING" && (
            <button
              type="button"
              className="mt-3 border border-border-default rounded px-3 py-1 text-sm"
              onClick={() =>
                patch(j.job, {
                  maxRows: 6,
                  maxCandidates: 5,
                  maxInputChars: 12000,
                  maxOutputTokens: 1200,
                })
              }
            >
              Use economical mapping limits
            </button>
          )}
          {j.job === "WO_MAPPING" && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
              {(
                [
                  ["maxRows", "Rows per request", 1, 100],
                  ["maxCandidates", "Candidates per row", 2, 30],
                  ["maxInputChars", "Input character cap", 2000, 100000],
                  ["maxOutputTokens", "Output token cap", 100, 128000],
                ] as const
              ).map(([key, label, min, max]) => (
                <label key={key} className="text-xs">
                  {label}
                  <input
                    type="number"
                    min={min}
                    max={max}
                    value={j[key]}
                    onChange={(e) =>
                      patch(j.job, { [key]: Number(e.target.value) })
                    }
                    className="block w-full mt-1 border border-border-default bg-surface-base rounded p-2"
                  />
                </label>
              ))}
            </div>
          )}
          {j.job === "WO_MAPPING" && (
            <div className="mt-3 text-xs text-text-secondary">
              Effective output:{" "}
              <strong>
                {Math.min(
                  j.maxOutputTokens,
                  models.find((m) => m.id === j.modelConfigId)?.maxTokens ||
                    j.maxOutputTokens,
                  128000,
                )}{" "}
                tokens
              </strong>{" "}
              · Model Max Tokens:{" "}
              {models.find((m) => m.id === j.modelConfigId)?.maxTokens ?? "—"}.{" "}
              {j.maxOutputTokens >
              (models.find((m) => m.id === j.modelConfigId)?.maxTokens ||
                Infinity)
                ? "Increase Model Max Tokens to use the full job limit."
                : ""}
            </div>
          )}
          {j.job === "WO_MAPPING" && (
            <div className="mt-3 flex flex-wrap items-end gap-4 text-sm">
              <label>
                Reasoning
                <select
                  className="block mt-1 border border-border-default bg-surface-base rounded p-2"
                  value={j.reasoningMode || "auto"}
                  onChange={(e) =>
                    patch(j.job, {
                      reasoningMode: e.target.value as Job["reasoningMode"],
                    })
                  }
                >
                  <option value="auto">
                    Automatic (complex recommendations)
                  </option>
                  <option value="off">Off</option>
                  <option value="low">Low</option>
                  <option value="high">High</option>
                  <option value="provider">Model default</option>
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={j.useProjectReferences ?? true}
                  onChange={(e) =>
                    patch(j.job, { useProjectReferences: e.target.checked })
                  }
                />{" "}
                Use authorized project references
              </label>
            </div>
          )}
          <div className="flex justify-end mt-4">
            <button
              disabled={busy}
              onClick={() => void save(j)}
              className="flex items-center gap-2 bg-primary text-white rounded px-3 py-2 text-sm"
            >
              <Save size={15} /> Save job
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}
