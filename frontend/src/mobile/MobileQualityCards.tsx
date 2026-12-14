import { useEffect, useRef, useState, type FormEvent } from "react";
import SignatureCanvas from "react-signature-canvas";
import { FileDown, Plus, QrCode, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import api from "../api/axios";
import { getPublicFileUrl } from "../api/baseUrl";
import { PermissionCode as P } from "../config/permissions";
import { useAuth } from "../context/AuthContext";
import { qualityService } from "../services/quality.service";
import { downloadBlob } from "../utils/file-download.utils";

const base = "/quality/inspections";
type Field = [key: string, label: string, type?: "number" | "date" | "time" | "textarea"];
type Values = Record<string, unknown>;
type Level = { stepOrder: number; stepName: string; status: string; signerDisplayName?: string; currentApprovalCount?: number; minApprovalsRequired?: number };
type Workflow = { canApprove: boolean; canReject: boolean; strategyName?: string; activeLevel?: Level; levels: Level[] };
type Signoff = { id: string; department: string; designation?: string; status?: string; signedAt?: string; signedByName?: string };
type Attachment = { id: string; url: string; originalName?: string; fileName?: string };
type Card = Values & { status: string; entries?: Values[]; signoffs?: Signoff[]; approvalWorkflow?: Workflow | null; attachmentDocuments?: Record<string, Attachment[]> };
type Qr = { token: string; qrCodeDataUrl: string; expiresAt: string };
type QueueRow = { runId: string; inspectionId: number; documentType: string; title: string; activityName?: string; elementName?: string; locationText?: string; activeLevel?: Level };
type Session = { inspectionId: number; expiresAt: string; signoff: Signoff; card: Values };
type InspectionOption = { id: number; activityName?: string; checklistName?: string; activity?: { activityName?: string }; status?: string };
const clearanceLines = [
  ["checklistPccAttached", "PCC checklist"], ["checklistWaterproofingAttached", "Waterproofing checklist"],
  ["checklistFormworkAttached", "Formwork checklist"], ["checklistReinforcementAttached", "Reinforcement checklist"],
  ["checklistMepAttached", "MEP checklist"], ["checklistConcretingAttached", "Concreting checklist"],
  ["concretePourCardAttached", "Concrete Pour Card"],
] as const;

const sharedFields: Field[] = [
  ["projectNameSnapshot", "Project"], ["elementName", "Element"], ["locationText", "Location"],
  ["contractorName", "Contractor"], ["formatNo", "Format number"], ["revisionNo", "Revision"],
];
const pourFields: Field[] = [...sharedFields, ["clientName", "Client"], ["consultantName", "Consultant"], ["remarks", "Remarks", "textarea"]];
const clearanceFields: Field[] = [...sharedFields, ["activityLabel", "Activity"], ["cardDate", "Card date", "date"],
  ["pourStartTime", "Start time", "time"], ["pourEndTime", "End time", "time"], ["pourLocation", "Pour location"],
  ["estimatedConcreteQty", "Estimated quantity (m³)", "number"], ["actualConcreteQty", "Actual quantity (m³)", "number"],
  ["pourNo", "Pour number"], ["gradeOfConcrete", "Grade"], ["placementMethod", "Placement method"],
  ["concreteSupplier", "Supplier"], ["cubeMouldCount", "Cube moulds", "number"], ["targetSlump", "Target slump (mm)", "number"], ["vibratorCount", "Vibrators", "number"]];
const entryFields: Field[] = [
  ["pourDate", "Pour date", "date"], ["supplierName", "Supplier"], ["truckNo", "Truck number"],
  ["deliveryChallanNo", "Delivery challan"], ["mixIdOrGrade", "Mix ID / grade"],
  ["quantityM3", "Quantity (m³)", "number"], ["cumulativeQtyM3", "Cumulative quantity (m³)", "number"],
  ["arrivalTimeAtSite", "Arrival time", "time"], ["batchStartTime", "Batch start time", "time"],
  ["finishingTime", "Finishing time", "time"], ["timeTakenMinutes", "Time taken (minutes)", "number"],
  ["slumpMm", "Slump (mm)", "number"], ["concreteTemperature", "Concrete temperature", "number"],
  ["noOfCubesTaken", "Cubes taken", "number"], ["supplierRepresentative", "Supplier representative"],
  ["contractorRepresentative", "Contractor representative"], ["clientRepresentative", "Client representative"], ["remarks", "Remarks", "textarea"],
];
const scanKeys = new Set(["truckNo", "deliveryChallanNo", "mixIdOrGrade", "quantityM3", "slumpMm", "batchStartTime", "supplierName"]);

export function qualityError(error: unknown, fallback: string) {
  const message = (error as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  return typeof message === "string" ? message : Array.isArray(message) ? message.join(" · ") : fallback;
}

function fieldValue(value: unknown, type?: string) {
  const text = String(value ?? "");
  return type === "date" ? text.slice(0, 10) : type === "time" ? text.slice(0, 5) : text;
}

function Fields({ fields, values, edit, onChange }: { fields: Field[]; values: Values; edit: boolean; onChange?: (key: string, value: unknown) => void }) {
  return <div className={edit ? "mobile-quality-fields" : "mobile-info-list"}>
    {fields.map(([key, label, type]) => {
      const value = fieldValue(values[key], type);
      if (!edit) return value && <div key={key}><span>{label}</span><strong>{value}</strong></div>;
      return <label className="mobile-stack" key={key}><span>{label}</span>{type === "textarea"
        ? <textarea className="mobile-textarea" value={value} onChange={(event) => onChange?.(key, event.target.value)} />
        : <input className="mobile-input" type={type || "text"} step={type === "number" ? "any" : undefined} value={value}
          onChange={(event) => onChange?.(key, type === "number" ? (event.target.value === "" ? null : event.target.valueAsNumber) : event.target.value)} />}</label>;
    })}
  </div>;
}

export function MobileCardQueue({ projectId }: { projectId: string }) {
  const { hasPermission } = useAuth();
  const canRead = hasPermission(P.QUALITY_POUR_CARD_APPROVE) || hasPermission(P.QUALITY_POUR_CLEARANCE_APPROVE);
  const [rows, setRows] = useState<QueueRow[] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!canRead) return;
    let live = true;
    api.get<{ data: QueueRow[] }>(`${base}/card-approvals/pending`, { params: { projectId } })
      .then(({ data }) => { if (live) setRows(data.data); })
      .catch((err) => { if (live) setError(qualityError(err, "Unable to load card approvals.")); });
    return () => { live = false; };
  }, [projectId, canRead, reload]);
  if (!canRead) return <p className="mobile-card mobile-card-pad">You do not have card approval access.</p>;
  return <div className="mobile-stack">
    {error ? <><p role="alert">{error}</p><button className="mobile-button secondary" onClick={() => { setError(""); setReload(reload + 1); }}>Retry</button></>
      : !rows ? <p role="status">Loading card approvals…</p>
      : !rows.length ? <p className="mobile-card mobile-card-pad">No cards waiting for your approval.</p>
      : rows.map((row) => <Link className="mobile-card mobile-card-pad mobile-stack" key={row.runId}
        to={`/m/projects/${projectId}/quality/inspections/${row.inspectionId}/${row.documentType === "CONCRETE_POUR_CARD" ? "pour-card" : "pre-pour-clearance"}`}>
        <strong>{row.title} · RFI #{row.inspectionId}</strong>
        <span>{[row.activityName, row.elementName, row.locationText].filter(Boolean).join(" · ")}</span>
        {row.activeLevel && <span className="mobile-chip warn">Level {row.activeLevel.stepOrder} · {row.activeLevel.stepName}</span>}
      </Link>)}
  </div>;
}

export function MobileDocument({ inspectionId, isPour }: { inspectionId: number; isPour: boolean }) {
  const { hasPermission } = useAuth();
  const [card, setCard] = useState<Card | null>(null);
  const [draft, setDraft] = useState<Card | null>(null);
  const [entryKeys, setEntryKeys] = useState<number[]>([]);
  const nextEntryKey = useRef(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const [remarks, setRemarks] = useState("");
  const [qr, setQr] = useState<{ signoffId: string; data: Qr } | null>(null);
  const [signing, setSigning] = useState<string | null>(null);
  const [scan, setScan] = useState<{ index: number; values: Values; text: string } | null>(null);
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [inspectionOptions, setInspectionOptions] = useState<InspectionOption[] | null>(null);
  const [inspectionOptionsError, setInspectionOptionsError] = useState("");
  const path = `${base}/${inspectionId}/${isPour ? "pour-card" : "pre-pour-clearance"}`;
  useEffect(() => {
    let live = true;
    api.get<Card>(path).then(({ data }) => { if (live) setCard(data); })
      .catch((err) => { if (live) setError(qualityError(err, "Unable to load the document.")); });
    return () => { live = false; };
  }, [path, revision]);
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try { await task(); } catch (err) { setError(qualityError(err, "The request failed. Please try again.")); }
    finally { setBusy(false); }
  };
  const refresh = async () => setCard((await api.get<Card>(path)).data);
  const draftState = card?.status === "DRAFT" || card?.status === "REJECTED";
  const canEdit = draftState && hasPermission(isPour ? P.QUALITY_POUR_CARD_UPDATE : P.QUALITY_POUR_CLEARANCE_UPDATE);
  const active = card?.isActivated !== false;
  const canSign = !isPour && draftState && active && hasPermission(P.QUALITY_POUR_CLEARANCE_SIGN);
  const canSubmit = draftState && active && hasPermission(isPour ? P.QUALITY_POUR_CARD_SUBMIT : P.QUALITY_POUR_CLEARANCE_SUBMIT);
  const approval = card?.approvalWorkflow;
  const approver = hasPermission(isPour ? P.QUALITY_POUR_CARD_APPROVE : P.QUALITY_POUR_CLEARANCE_APPROVE);
  const canApprove = card?.status === "SUBMITTED" && approver && !!approval?.canApprove;
  const canReject = card?.status === "SUBMITTED" && approver && !!approval?.canReject;
  const fields = isPour ? pourFields : clearanceFields;
  const visible = draft || card;
  const updateEntry = (index: number, key: string, value: unknown) => setDraft((old) => old && ({
    ...old, entries: old.entries?.map((entry, row) => row === index ? { ...entry, [key]: value } : entry),
  }));
  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !canEdit || busy) return;
    void run(async () => {
      const payload: Values = Object.fromEntries(fields.map(([key]) => [key, draft[key]]));
      if (isPour) payload.entries = (draft.entries || []).map((entry, idx) => ({ ...entry, slNo: idx + 1 }));
      else {
        payload.attachments = draft.attachments;
        payload.attachmentChecklistSelections = draft.attachmentChecklistSelections;
      }
      await api.put(path, payload);
      setDraft(null);
      setScan(null);
      await refresh();
      setNotice("Document saved.");
    });
  }
  return <div className="mobile-stack mobile-quality-tools">
    {error && <p className="mobile-chip danger" role="alert">{error}</p>}
    {notice && <p className="mobile-chip" role="status">{notice}</p>}
    {!visible && (error ? <button className="mobile-button secondary" onClick={() => { setError(""); setRevision((n) => n + 1); }}>Retry</button> : <p role="status">Loading document…</p>)}
    {visible && <form onSubmit={save} className="mobile-stack">
      <section className="mobile-card mobile-card-pad mobile-stack">
        <div className="mobile-row"><h2 className="mobile-title">{isPour ? "Concrete Pour Card" : "Clearance Certificate"}</h2><span className="mobile-chip">{visible.status}</span></div>
        {!active && <p className="mobile-chip warn">Waiting for {[visible.activationStageName, visible.activationApprovalLevelName].filter(Boolean).join(" · ") || "the configured RFI approval milestone"}.</p>}
        <Fields fields={fields} values={visible} edit={!!draft} onChange={(key, value) => setDraft({ ...visible, [key]: value })} />
      </section>
      {isPour && <section className="mobile-card mobile-card-pad mobile-stack">
        <h3 className="mobile-title">Truck and batch entries</h3>
        {!visible.entries?.length && <p>No batch entries.</p>}
        {visible.entries?.map((entry, index) => <details className="mobile-quality-entry" key={draft ? entryKeys[index] : index} open={draft ? true : undefined}>
          <summary>Batch {index + 1}{entry.truckNo ? ` · ${entry.truckNo}` : ""}</summary>
          <Fields fields={entryFields} values={entry} edit={!!draft} onChange={(key, value) => updateEntry(index, key, value)} />
          {draft && <label className="mobile-button secondary">Scan batch slip
            <input hidden type="file" accept="image/*" capture="environment" disabled={busy} onChange={(event) => {
              const file = event.target.files?.[0]; event.target.value = "";
              if (!file) return;
              setScanProgress(0);
              void run(async () => {
                try {
                  const { readBatchSlip, extractBatchSlip } = await import("./mobileBatchSlip");
                  const [text, aliases] = await Promise.all([
                    readBatchSlip(file, setScanProgress),
                    api.get<Record<string, string[]>>("/quality/batch-slip-config", { params: { projectId: card?.projectId } }).then((res) => res.data).catch(() => ({})),
                  ]);
                  setScan({ index, values: extractBatchSlip(text, aliases), text });
                } finally { setScanProgress(null); }
              });
            }} />
          </label>}
          {scanProgress !== null && <p role="status">Reading batch slip… {Math.round(scanProgress * 100)}%</p>}
          {draft && scan?.index === index && <div className="mobile-quality-entry mobile-stack">
            <h4>Review recognized fields</h4>
            {!Object.keys(scan.values).length && <p>No fields matched. Enter the values below.</p>}
            <Fields fields={entryFields.filter(([key]) => scanKeys.has(key))} values={scan.values} edit onChange={(key, value) => setScan({ ...scan, values: { ...scan.values, [key]: value } })} />
            <details><summary>Recognized text</summary><pre className="mobile-quality-ocr-text">{scan.text || "No text recognized."}</pre></details>
            <div className="mobile-action-row"><button type="button" className="mobile-button" onClick={() => {
              const values = Object.fromEntries(Object.entries(scan.values).filter(([, value]) => value !== "" && value !== null));
              setDraft({ ...draft, entries: draft.entries?.map((row, idx) => idx === index ? { ...row, ...values } : row) });
              setScan(null);
            }}>Apply to batch</button><button type="button" className="mobile-button secondary" onClick={() => setScan(null)}>Discard scan</button></div>
          </div>}
          {!!Array.isArray(entry.cubeIds) && !!entry.cubeIds.length && <p>Cube IDs: {entry.cubeIds.join(", ")}</p>}
          {draft && <button type="button" className="mobile-button danger" disabled={busy} onClick={() => {
            setEntryKeys(entryKeys.filter((_, row) => row !== index));
            setDraft({ ...draft, entries: draft.entries?.filter((_, row) => row !== index) });
            setScan(null);
          }}><Trash2 size={16} /> Remove batch</button>}
        </details>)}
        {draft && <button type="button" className="mobile-button secondary" disabled={busy} onClick={() => {
          setEntryKeys([...entryKeys, nextEntryKey.current++]);
          setDraft({ ...draft, entries: [...(draft.entries || []), {}] });
        }}><Plus size={16} /> Add batch</button>}
      </section>}
      {!isPour && <section className="mobile-card mobile-card-pad mobile-stack">
        <h3 className="mobile-title">Supporting checklists and documents</h3>
        {clearanceLines.map(([key, label]) => {
          const states = visible.attachments as Record<string, string> | undefined;
          const documents = card?.attachmentDocuments?.[key] || [];
          const allSelections = visible.attachmentChecklistSelections as Record<string, number[]> | undefined;
          const selected = allSelections?.[key] || [];
          return <details key={key} className="mobile-quality-entry">
            <summary>{label} · {states?.[key] || "NO"}{documents.length ? ` · ${documents.length} files` : ""}</summary>
            {draft && <label className="mobile-stack">Attached
              <select className="mobile-select" value={states?.[key] || "NO"} onChange={(event) => setDraft({ ...draft, attachments: { ...states, [key]: event.target.value } })}>
                <option value="NO">No</option><option value="YES">Yes</option><option value="NA">Not applicable</option>
              </select>
            </label>}
            {states?.[key] === "YES" && <div className="mobile-stack">
              {!!selected.length && <p>Linked RFIs: {selected.map((id) => `#${id}`).join(", ")}</p>}
              {draft && <><label className="mobile-stack">Link related RFIs
                {!inspectionOptions ? <button type="button" className="mobile-button secondary" disabled={busy} onClick={() => void run(async () => {
                  setInspectionOptionsError("");
                  try {
                    const { data } = await api.get<InspectionOption[] | { data: InspectionOption[] }>(base, {
                      params: { projectId: card?.projectId, epsNodeId: card?.epsNodeId ?? undefined },
                    });
                    setInspectionOptions((Array.isArray(data) ? data : data.data).filter((option) => option.id !== inspectionId && !["CANCELED", "CANCELLED", "REVERSED"].includes(option.status || "")));
                  } catch (err) { setInspectionOptionsError(qualityError(err, "Unable to load related RFIs.")); }
                })}>Load related RFIs</button>
                  : inspectionOptions.length ? <select className="mobile-select" value="" aria-label={`Add related RFI to ${label}`} onChange={(event) => {
                    const id = Number(event.target.value);
                    if (id) setDraft({ ...draft, attachmentChecklistSelections: { ...allSelections, [key]: [...new Set([...selected, id])] } });
                  }}><option value="">Select related RFI</option>{inspectionOptions.filter((option) => !selected.includes(option.id)).map((option) => <option key={option.id} value={option.id}>#{option.id} · {option.activityName || option.checklistName || option.activity?.activityName || "RFI"}</option>)}</select>
                    : <span>No eligible RFIs found at this location.</span>}
              </label>
              {inspectionOptionsError && <p role="alert">{inspectionOptionsError}</p>}
              {!!selected.length && <div className="mobile-action-row">{selected.map((id) => <button type="button" className="mobile-button secondary" key={id} onClick={() => {
                setDraft({ ...draft, attachmentChecklistSelections: { ...allSelections, [key]: selected.filter((value) => value !== id) } });
              }}>Remove RFI #{id}</button>)}</div>}</>}
            </div>}
            {documents.map((file) => <div className="mobile-row" key={file.id}>
              <a href={getPublicFileUrl(file.url)} target="_blank" rel="noreferrer">{file.originalName || file.fileName || "Attachment"}</a>
              {!draft && draftState && hasPermission(P.QUALITY_POUR_CLEARANCE_ATTACHMENT_DELETE) &&
                <button type="button" className="mobile-icon-button" aria-label={`Delete ${file.originalName || "attachment"}`} disabled={busy} onClick={() => {
                  if (!window.confirm("Delete this attachment?")) return;
                  void run(async () => { await qualityService.deletePrePourClearanceAttachment(inspectionId, key, file.id); await refresh(); });
                }}><Trash2 size={16} /></button>}
            </div>)}
            {!draft && draftState && hasPermission(P.QUALITY_POUR_CLEARANCE_ATTACHMENT_UPLOAD) && documents.length < 5 &&
              <ClearanceUpload busy={busy} upload={async (file) => {
                await qualityService.uploadPrePourClearanceAttachment(inspectionId, key, file); await refresh();
              }} />}
          </details>;
        })}
      </section>}
      {draft && <div className="mobile-action-row"><button className="mobile-button" disabled={busy}>Save changes</button>
        <button type="button" className="mobile-button secondary" disabled={busy} onClick={() => { setDraft(null); setScan(null); }}>Cancel</button></div>}
    </form>}
    {!draft && card && <>
      {!isPour && !!card.signoffs?.length && <section className="mobile-card mobile-card-pad mobile-stack">
        <h3 className="mobile-title">Signatories</h3>
        {card.signoffs.map((signoff) => {
          const signed = signoff.status === "SIGNED" || !!signoff.signedAt;
          const generate = async () => (await api.post<Qr>(`${path}/signoffs/${encodeURIComponent(signoff.id)}/qr`)).data;
          return <div className="mobile-quality-entry mobile-stack" key={signoff.id}>
            <div className="mobile-row"><strong>{signoff.department}</strong><span className="mobile-chip">{signed ? "Signed" : "Pending"}</span></div>
            {signoff.designation && <span>{signoff.designation}</span>}
            {signoff.signedByName && <small>{signoff.signedByName}{signoff.signedAt && ` · ${new Date(signoff.signedAt).toLocaleString()}`}</small>}
            {canSign && !signed && <div className="mobile-action-row">
              <button className="mobile-button secondary" disabled={busy} onClick={() => void run(async () => {
                const data = qr?.signoffId === signoff.id && new Date(qr.data.expiresAt).getTime() > Date.now() ? qr.data : await generate();
                setQr({ signoffId: signoff.id, data }); setSigning(signoff.id);
              })}>Sign</button>
              <button className="mobile-button secondary" disabled={busy} onClick={() => void run(async () => { setSigning(null); setQr({ signoffId: signoff.id, data: await generate() }); })}>
                <QrCode size={16} /> {qr?.signoffId === signoff.id ? "Regenerate QR" : "Generate QR"}
              </button>
            </div>}
            {!signed && qr?.signoffId === signoff.id && (signing === signoff.id
              ? <MobileSignatureAction busy={busy} onSign={(signatureData) => void run(async () => {
                await api.post(`${base}/mobile-signature-sessions/${encodeURIComponent(qr.data.token)}/confirm`, { signatureData });
                setSigning(null); setQr(null); await refresh(); setNotice("Signature saved.");
              })} />
              : <div className="mobile-stack"><img className="mobile-quality-qr" src={qr.data.qrCodeDataUrl} alt={`Signature QR for ${signoff.department}`} />
                <small>Expires {new Date(qr.data.expiresAt).toLocaleTimeString()}</small>
                <Link to={`/m/signature/confirm?token=${encodeURIComponent(qr.data.token)}`}>Open signing request</Link></div>)}
          </div>;
        })}
      </section>}
      {approval && <section className="mobile-card mobile-card-pad mobile-stack">
        <h3 className="mobile-title">Approval levels</h3>
        {approval.strategyName && <p>{approval.strategyName}</p>}
        <ol className="mobile-snag-levels">{approval.levels.map((level) => <li key={level.stepOrder}>
          <strong>Level {level.stepOrder} · {level.stepName}</strong><span className="mobile-chip">{level.status}</span>
          <small>{level.signerDisplayName || (level.minApprovalsRequired ? `${level.currentApprovalCount || 0}/${level.minApprovalsRequired} approvals` : "")}</small>
        </li>)}</ol>
      </section>}
      {decision && <form className="mobile-card mobile-card-pad mobile-stack" onSubmit={(event) => {
        event.preventDefault();
        if (busy || (decision === "reject" ? !canReject || !remarks.trim() : !canApprove)) return;
        void run(async () => {
          const { data } = await api.post<Card>(`${path}/${decision}`, { remarks: remarks.trim() });
          setDecision(null); setRemarks(""); await refresh();
          setNotice(decision === "reject" ? "Document rejected." : data.status === "SUBMITTED" ? "Approval recorded. The workflow is still pending." : "Document approved.");
        });
      }}>
        <label className="mobile-stack">Remarks<textarea className="mobile-textarea" value={remarks} required={decision === "reject"} onChange={(event) => setRemarks(event.target.value)} /></label>
        <div className="mobile-action-row"><button className={decision === "reject" ? "mobile-button danger" : "mobile-button"} disabled={busy}>{decision === "reject" ? "Confirm rejection" : "Confirm approval"}</button>
          <button type="button" className="mobile-button secondary" disabled={busy} onClick={() => { setDecision(null); setRemarks(""); }}>Cancel</button></div>
      </form>}
      {!decision && <div className="mobile-action-row">
        {canEdit && <button className="mobile-button secondary" disabled={busy} onClick={() => {
          setDraft(card); setEntryKeys((card.entries || []).map(() => nextEntryKey.current++));
        }}>Edit document</button>}
        {canSubmit && <button className="mobile-button" disabled={busy} onClick={() => void run(async () => {
          await api.post(`${path}/submit`); await refresh(); setNotice("Submitted for approval.");
        })}>Submit</button>}
        {canApprove && <button className="mobile-button" disabled={busy} onClick={() => setDecision("approve")}>Approve</button>}
        {canReject && <button className="mobile-button danger" disabled={busy} onClick={() => setDecision("reject")}>Reject</button>}
        {card.status === "SUBMITTED" && !approval && <p className="mobile-chip warn">No approval workflow is available for this submission.</p>}
        <button className="mobile-button secondary" disabled={busy} onClick={() => void run(async () => {
          const blob = isPour ? await qualityService.downloadPourCardPdf(inspectionId) : await qualityService.downloadPrePourClearancePdf(inspectionId);
          downloadBlob(blob, `${isPour ? "pour-card" : "clearance"}-${inspectionId}.pdf`);
        })}><FileDown size={16} /> PDF</button>
      </div>}
    </>}
  </div>;
}

function ClearanceUpload({ busy, upload }: { busy: boolean; upload: (file: File) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  return <div className="mobile-stack">
    <label className="mobile-button secondary">Choose attachment
      <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden disabled={busy || sending} onChange={(event) => {
        setFile(event.target.files?.[0] || null); setError(""); event.target.value = "";
      }} />
    </label>
    {file && <button type="button" className="mobile-button secondary" disabled={busy || sending} onClick={async () => {
      setSending(true); setError("");
      try { await upload(file); setFile(null); }
      catch (err) { setError(qualityError(err, "Unable to upload the document.")); }
      finally { setSending(false); }
    }}>{sending ? "Uploading…" : error ? `Retry ${file.name}` : `Upload ${file.name}`}</button>}
    {error && <p className="mobile-chip danger" role="alert">{error}</p>}
  </div>;
}

function MobileSignatureAction({ busy, onSign }: { busy: boolean; onSign: (data?: string) => void }) {
  const [draw, setDraw] = useState(false);
  const [ink, setInk] = useState(false);
  const pad = useRef<SignatureCanvas>(null);
  return <div className="mobile-stack">
    {draw && <SignatureCanvas ref={pad} onEnd={() => setInk(true)} canvasProps={{ className: "mobile-quality-signature", "aria-label": "Draw signature" }} />}
    <div className="mobile-action-row">
      <button className="mobile-button" disabled={busy || (draw && !ink)} onClick={() => onSign(draw ? pad.current?.getCanvas().toDataURL("image/png") : undefined)}>{draw ? "Apply drawn signature" : "Sign with saved profile"}</button>
      <button className="mobile-button secondary" disabled={busy} onClick={() => { setDraw(!draw); setInk(false); }}>{draw ? "Use profile instead" : "Draw signature"}</button>
      {draw && <button className="mobile-button secondary" disabled={busy} onClick={() => { pad.current?.clear(); setInk(false); }}>Clear</button>}
    </div>
  </div>;
}

export function MobileSignatureSession({ token }: { token: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [signed, setSigned] = useState(false);
  const [reload, setReload] = useState(0);
  const path = `${base}/mobile-signature-sessions/${encodeURIComponent(token)}`;
  useEffect(() => {
    if (!token) return;
    let live = true;
    api.get<Session>(path).then(({ data }) => { if (live) setSession(data); })
      .catch((err) => { if (live) setError(qualityError(err, "Unable to load the signing request.")); });
    return () => { live = false; };
  }, [path, token, reload]);
  return <div className="mobile-card mobile-card-pad mobile-stack">
    {!token && <p>Open a signature QR or enter its token from the QR screen.</p>}
    {error && <p className="mobile-chip danger" role="alert">{error}</p>}
    {token && !session && (error ? <button className="mobile-button secondary" onClick={() => { setError(""); setReload(reload + 1); }}>Retry</button> : <p role="status">Loading signing request…</p>)}
    {signed ? <p role="status">Signature saved.</p> : session && <>
      <h2 className="mobile-title">{session.signoff.department}</h2>
      <p>{[session.signoff.designation, session.card.projectNameSnapshot, session.card.elementName, session.card.pourLocation].filter(Boolean).join(" · ")}</p>
      <p>RFI #{session.inspectionId} · Expires {new Date(session.expiresAt).toLocaleTimeString()}</p>
      <MobileSignatureAction busy={busy} onSign={async (signatureData) => {
        setBusy(true); setError("");
        try { await api.post(`${path}/confirm`, { signatureData }); setSigned(true); }
        catch (err) { setError(qualityError(err, "Unable to save the signature.")); }
        finally { setBusy(false); }
      }} />
    </>}
  </div>;
}
