import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, FileSpreadsheet, FileText, Search } from "lucide-react";
import api from "../../api/axios";
import { useAuth } from "../../context/AuthContext";
import { downloadBlob } from "../../utils/file-download.utils";

type ReportModule = "ehs" | "quality";
const catalog: Record<ReportModule, [string, string, string, string][]> = {
  ehs: [
    ["ehs-observations", "Site Observations", "EHS.SITE_OBS.READ", "Raised date"],
    ["ehs-incidents", "Incident Register", "EHS.INCIDENTREGISTER.MANAGE", "Incident date"],
    ["ehs-manhours", "Manhours", "EHS.MANHOUR.READ", "Reporting month"],
    ["ehs-inspections", "Inspections", "EHS.INSPECTION.READ", "Due date"],
    ["ehs-training", "Training", "EHS.TRAINING.READ", "Training date"],
    ["ehs-legal", "Legal Register", "EHS.LEGAL.READ", "Expiry date"],
    ["ehs-machinery", "Machinery Register", "EHS.MACHINERY.MANAGE", "Expiry date"],
    ["ehs-vehicles", "Vehicle Register", "EHS.VEHICLE.MANAGE", "Insurance date"],
    ["ehs-competency", "Competency Register", "EHS.COMPETENCY.MANAGE", "Licence expiry"],
    ["ehs-performance", "Monthly Performance", "EHS.PERFORMANCE.MANAGE", "Reporting month"],
  ],
  quality: [
    ["quality-rfis", "RFI and Inspection Register", "QUALITY.INSPECTION.READ", "Request date"],
    ["quality-observations", "Site Observations", "QUALITY.SITE_OBS.READ", "Raised date"],
    ["quality-ncr", "Non-Conformance Register", "QUALITY.NCR.READ", "Reported date"],
    ["quality-snags", "Snag and De-snag Register", "QUALITY.SNAG.READ", "Raised date"],
    ["quality-cubes", "Concrete Cube Tests", "QUALITY.CUBE_TEST.READ", "Cast date"],
    ["quality-material-tests", "Material Test Register", "QUALITY.TEST.READ", "Test date"],
    ["quality-audits", "Audit Register", "QUALITY.AUDIT.READ", "Audit date"],
  ],
};

type Snapshot = {
  title: string; project: string; generatedAt: string;
  columns: string[]; rows: (string | number | null)[][]; total: number; page: number;
};

const empty = { from: "", to: "", q: "" };
const pageSize = 25;
export const canViewRegisterReports = (module: ReportModule, can: (permission: string) => boolean) =>
  catalog[module].some((entry) => can(entry[2]));

function errorMessage(error: unknown) {
  const response = (error as { response?: { data?: { message?: string }; status?: number } })?.response;
  return typeof response?.data?.message === "string" ? response.data.message :
    response?.status === 403 ? "You do not have access to this report for this project." : "Could not load the report. Try again.";
}

export default function ProjectRegisterReports({ projectId, module }: { projectId: string; module: ReportModule }) {
  const { hasPermission } = useAuth();
  const reports = catalog[module].filter((row) => hasPermission(row[2]));
  const [selection, setSelection] = useState("");
  const selected = reports.find(([id]) => id === selection) ?? reports[0];
  const reportId = selected?.[0];
  const canDownload = !reportId?.endsWith("-observations") || hasPermission(`${module.toUpperCase()}.SITE_OBS.EXPORT`);
  const endpoint = reportId ? `/project-register-reports/${projectId}/${reportId}` : null;
  const [fields, setFields] = useState(empty);
  const [filters, setFilters] = useState(empty);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ key: string; report?: Snapshot; error?: string } | null>(null);
  const [formatBusy, setFormatBusy] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const params = useMemo(() => ({ from: filters.from || undefined, to: filters.to || undefined, q: filters.q.trim() || undefined, page }), [filters, page]);
  const key = JSON.stringify([endpoint, params, reload]);
  const view = result?.key === key ? result : null;
  const preview = view?.report;
  const unapplied = fields.from !== filters.from || fields.to !== filters.to || fields.q !== filters.q;

  useEffect(() => {
    if (!endpoint) return;
    const controller = new AbortController();
    api.get<Snapshot>(endpoint, { params, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setResult({ key, report: data }); })
      .catch((error) => { if (!controller.signal.aborted) setResult({ key, error: errorMessage(error) }); });
    return () => controller.abort();
  }, [endpoint, key, params]);

  const apply = (event: FormEvent) => {
    event.preventDefault();
    setDownloadError("");
    setPage(1);
    setFilters(fields);
    setReload((n) => n + 1);
  };

  const download = async (format: "pdf" | "xlsx") => {
    if (!endpoint || !preview || !canDownload || unapplied || formatBusy) return;
    setFormatBusy(format);
    setDownloadError("");
    try {
      const response = await api.get<Blob>(endpoint, { params: { ...params, format, page: undefined }, responseType: "blob" });
      const filename = /filename="([^"]+)"/.exec(String(response.headers["content-disposition"] || ""))?.[1];
      const istStamp = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 19).replace(/:/g, "").replace("T", "_");
      downloadBlob(response.data, filename || `${reportId}_project-${projectId}_${istStamp}-IST.${format}`);
    } catch (error) {
      const data = (error as { response?: { data?: unknown } })?.response?.data;
      const parsed = data instanceof Blob ? await data.text().then((raw) => JSON.parse(raw)).catch(() => undefined) : undefined;
      setDownloadError(typeof parsed?.message === "string" ? parsed.message : errorMessage(error));
    } finally { setFormatBusy(null); }
  };

  if (!selected) return null;
  return <section className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold text-text-primary">Reports</h2>
        {preview && <p className="text-sm text-text-muted">{preview.project} · {preview.total.toLocaleString()} records</p>}
      </div>
      {canDownload && <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!preview || unapplied || !!formatBusy} onClick={() => void download("pdf")}
          className="inline-flex items-center gap-2 rounded-md border border-border-default px-3 py-2 text-sm text-text-primary disabled:opacity-50">
          <FileText size={16} /> {formatBusy === "pdf" ? "Preparing PDF…" : "Download PDF"}
        </button>
        <button type="button" disabled={!preview || unapplied || !!formatBusy} onClick={() => void download("xlsx")}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm text-on-primary disabled:opacity-50">
          <FileSpreadsheet size={16} /> {formatBusy === "xlsx" ? "Preparing Excel…" : "Download Excel"}
        </button>
      </div>}
    </div>
    <form onSubmit={apply} className="flex flex-wrap items-end gap-3">
      <label className="grid min-w-0 gap-1 text-sm">Report
        <select value={reportId} onChange={(event) => {
          setSelection(event.target.value); setPage(1); setFields(empty); setFilters(empty); setDownloadError("");
        }} className="max-w-full rounded-md border border-border-default bg-surface-base px-3 py-2">
          {reports.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">{selected[3]} from
        <input type="date" value={fields.from} max={fields.to || undefined} onChange={(e) => setFields({ ...fields, from: e.target.value })}
          className="rounded-md border border-border-default bg-surface-base px-3 py-2" />
      </label>
      <label className="grid gap-1 text-sm">{selected[3]} to
        <input type="date" value={fields.to} min={fields.from || undefined} onChange={(e) => setFields({ ...fields, to: e.target.value })}
          className="rounded-md border border-border-default bg-surface-base px-3 py-2" />
      </label>
      <label className="grid min-w-0 gap-1 text-sm">Search records
        <input type="search" maxLength={120} value={fields.q} onChange={(e) => setFields({ ...fields, q: e.target.value })}
          className="max-w-full rounded-md border border-border-default bg-surface-base px-3 py-2" />
      </label>
      <button type="submit" className="inline-flex items-center gap-2 rounded-md border border-border-default px-3 py-2 text-sm"><Search size={16} /> Apply filters</button>
      {(fields.from || fields.to || fields.q || filters.from || filters.to || filters.q) && <button type="button" onClick={() => {
        setFields(empty); setFilters(empty); setPage(1); setDownloadError("");
      }} className="rounded-md px-3 py-2 text-sm text-text-secondary">Clear filters</button>}
    </form>
    {(view?.error || downloadError) && <p role="alert" className="text-sm text-error">{downloadError || view?.error}</p>}
    {!view && <p role="status" className="py-5 text-sm text-text-muted">Loading report…</p>}
    {preview && <div className="space-y-3">
      <div className="flex flex-wrap justify-between gap-2 text-sm text-text-muted">
        <span>{preview.title}</span>
        <span>Preview generated {new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(preview.generatedAt))} IST</span>
      </div>
      <div className="max-w-full overflow-auto rounded-md border border-border-default">
        <table className="w-full text-left text-sm">
          <thead className="bg-surface-raised"><tr>{preview.columns.map((header) =>
            <th key={header} scope="col" className="min-w-24 px-3 py-2 font-semibold">{header}</th>,
          )}</tr></thead>
          <tbody>{preview.rows.length ? preview.rows.map((row, i) =>
            <tr key={i} className="border-t border-border-subtle">{row.map((cell, j) =>
              <td key={j} className="max-w-80 whitespace-pre-wrap break-words px-3 py-2 align-top">{cell ?? "—"}</td>,
            )}</tr>,
          ) : <tr><td colSpan={preview.columns.length} className="px-3 py-5 text-text-muted">No records match the selected filters.</td></tr>}</tbody>
        </table>
      </div>
      {preview.total > pageSize && <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
        <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, preview.total)} of {preview.total}</span>
        <button type="button" title="Previous page" aria-label="Previous page" disabled={page === 1} onClick={() => setPage(page - 1)}
          className="rounded-md border border-border-default p-2 disabled:opacity-50"><ChevronLeft size={16} /></button>
        <button type="button" title="Next page" aria-label="Next page" disabled={page * pageSize >= preview.total} onClick={() => setPage(page + 1)}
          className="rounded-md border border-border-default p-2 disabled:opacity-50"><ChevronRight size={16} /></button>
      </div>}
    </div>}
  </section>;
}
