import { useState, useEffect } from "react";
import {
  Plus,
  Edit2,
  Trash2,
  X,
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  Upload,
} from "lucide-react";
import api from "../../../api/axios";

interface Props {
  projectId: number;
}

const EhsLegalRegister: React.FC<Props> = ({ projectId }) => {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [documentFile, setDocumentFile] = useState<File | null>(null);

  // Delete Confirmation State
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deleteStep, setDeleteStep] = useState(0);

  const [formData, setFormData] = useState({
    requirement: "",
    documentNumber: "",
    responsibility: "Client",
    status: "Valid",
    certifiedDate: "",
    certifiedDateNotApplicable: false,
    expiryDate: "",
    expiryDateNotApplicable: false,
    remarks: "",
    documentUrl: "",
    documentOriginalName: "",
    documentMimeType: "",
    documentSize: null as number | null,
  });

  const [stats, setStats] = useState({
    valid: 0,
    expiringSoon: 0,
    expired: 0,
  });

  useEffect(() => {
    fetchData();
  }, [projectId]);

  const fetchData = async () => {
    try {
      const response = await api.get(`/ehs/${projectId}/legal`);
      setData(response.data);
      calculateStats(response.data);
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  const calculateStats = (items: any[]) => {
    const today = new Date();
    const next30Days = new Date();
    next30Days.setDate(today.getDate() + 30);

    let valid = 0;
    let expiringSoon = 0;
    let expired = 0;

    items.forEach((item) => {
      if (item.expiryDateNotApplicable || !item.expiryDate) {
        valid++; // Assuming no expiry date means perpetual validity
        return;
      }

      const expiry = new Date(item.expiryDate);

      if (expiry < today) {
        expired++;
      } else if (expiry <= next30Days) {
        expiringSoon++;
      } else {
        valid++;
      }
    });

    setStats({ valid, expiringSoon, expired });
  };

  const getStatusStyle = (item: any) => {
    if (item.expiryDateNotApplicable || !item.expiryDate) return "";
    const today = new Date();
    const next30Days = new Date();
    next30Days.setDate(today.getDate() + 30);
    const expiry = new Date(item.expiryDate);

    if (expiry < today) return "bg-error-muted text-red-700 font-bold"; // Row style for expired
    return "";
  };

  const getStatusLabel = (item: any) => {
    if (item.expiryDateNotApplicable)
      return { label: "Not Applicable", color: "bg-gray-200 text-gray-700" };
    if (!item.expiryDate)
      return { label: "Valid", color: "bg-green-100 text-green-700" };

    const today = new Date();
    const next30Days = new Date();
    next30Days.setDate(today.getDate() + 30);
    const expiry = new Date(item.expiryDate);

    if (expiry < today)
      return { label: "Expired", color: "bg-red-100 text-red-700" };
    if (expiry <= next30Days)
      return { label: "Expiring Soon", color: "bg-orange-100 text-orange-700" };
    return { label: "Valid", color: "bg-green-100 text-green-700" };
  };

  const handleEdit = (item: any) => {
    setFormData({
      requirement: item.requirement,
      documentNumber: item.documentNumber || "",
      responsibility: item.responsibility,
      status: item.status,
      certifiedDate: item.certifiedDate || "",
      certifiedDateNotApplicable: Boolean(item.certifiedDateNotApplicable),
      expiryDate: item.expiryDate || "",
      expiryDateNotApplicable: Boolean(item.expiryDateNotApplicable),
      remarks: item.remarks || "",
      documentUrl: item.documentUrl || "",
      documentOriginalName: item.documentOriginalName || "",
      documentMimeType: item.documentMimeType || "",
      documentSize: item.documentSize || null,
    });
    setDocumentFile(null);
    setEditingId(item.id);
    setShowModal(true);
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await api.delete(`/ehs/legal/${deleteId}`);
      setDeleteId(null);
      setDeleteStep(0);
      fetchData();
    } catch (error) {
      console.error(error);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const uploaded = documentFile
        ? await uploadEhsDocument(documentFile, "legal")
        : {};
      const payload = {
        ...formData,
        ...uploaded,
        certifiedDate: formData.certifiedDateNotApplicable
          ? null
          : formData.certifiedDate,
        expiryDate: formData.expiryDateNotApplicable
          ? null
          : formData.expiryDate,
        projectId,
      };

      if (editingId) {
        await api.put(`/ehs/legal/${editingId}`, payload);
      } else {
        await api.post(`/ehs/${projectId}/legal`, payload);
      }
      setShowModal(false);
      setEditingId(null);
      resetForm();
      fetchData();
    } catch (error) {
      console.error(error);
    }
  };

  const resetForm = () => {
    setFormData({
      requirement: "",
      documentNumber: "",
      responsibility: "Client",
      status: "Valid",
      certifiedDate: "",
      certifiedDateNotApplicable: false,
      expiryDate: "",
      expiryDateNotApplicable: false,
      remarks: "",
      documentUrl: "",
      documentOriginalName: "",
      documentMimeType: "",
      documentSize: null,
    });
    setDocumentFile(null);
  };

  const uploadEhsDocument = async (file: File, recordType: string) => {
    const body = new FormData();
    body.append("recordType", recordType);
    body.append("file", file);
    const response = await api.post(`/ehs/${projectId}/documents`, body, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  };

  const renderDocumentLink = (item: any) =>
    item.documentUrl ? (
      <a
        href={item.documentUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-primary font-bold hover:underline"
      >
        <FileText className="w-4 h-4" />
        View
      </a>
    ) : (
      "-"
    );

  const renderDate = (date: string, notApplicable?: boolean) => {
    if (notApplicable) return "Not Applicable";
    return date ? new Date(date).toLocaleDateString("en-GB") : "-";
  };

  if (loading) return <div>Loading...</div>;

  return (
    <div className="ehs-register space-y-6">
      {/* Stats Cards */}
      <div className="ehs-register-summary grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-surface-card p-6 rounded-2xl border border-border-subtle shadow-sm flex items-center justify-between">
          <div>
            <p className="text-sm text-text-muted mb-1">Valid</p>
            <p className="text-3xl font-black text-text-primary">
              {stats.valid}
            </p>
          </div>
          <div className="bg-green-100 p-3 rounded-xl">
            <CheckCircle2 className="w-6 h-6 text-success" />
          </div>
        </div>
        <div className="bg-surface-card p-6 rounded-2xl border border-border-subtle shadow-sm flex items-center justify-between">
          <div>
            <p className="text-sm text-text-muted mb-1">
              Expiring Soon (30 Days)
            </p>
            <p className="text-3xl font-black text-text-primary">
              {stats.expiringSoon}
            </p>
          </div>
          <div className="bg-orange-100 p-3 rounded-xl">
            <Clock className="w-6 h-6 text-orange-600" />
          </div>
        </div>
        <div className="bg-surface-card p-6 rounded-2xl border border-border-subtle shadow-sm flex items-center justify-between">
          <div>
            <p className="text-sm text-text-muted mb-1">Expired</p>
            <p className="text-3xl font-black text-error">{stats.expired}</p>
          </div>
          <div className="bg-red-100 p-3 rounded-xl">
            <AlertTriangle className="w-6 h-6 text-error" />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="ehs-register-panel bg-surface-card rounded-2xl border border-border-subtle shadow-sm overflow-hidden">
        <div className="ehs-register-toolbar p-6 border-b flex justify-between items-center">
          <h3 className="font-bold text-text-primary">
            Legal Compliance Register
          </h3>
          <button
            onClick={() => {
              setEditingId(null);
              resetForm();
              setShowModal(true);
            }}
            className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-lg text-sm font-bold hover:bg-primary-dark transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add Compliance
          </button>
        </div>
        <div className="ehs-register-table-scroll overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-surface-base text-xs font-bold uppercase text-text-muted">
              <tr>
                <th className="px-6 py-4">SI</th>
                <th className="px-6 py-4">Requirement</th>
                <th className="px-6 py-4">Document No.</th>
                <th className="px-6 py-4">Responsibility</th>
                <th className="px-6 py-4">Status</th>
                <th className="px-6 py-4">Certified Date</th>
                <th className="px-6 py-4">Expiry Date</th>
                <th className="px-6 py-4">Document</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.map((item, index) => {
                const status = getStatusLabel(item);
                const rowClass = getStatusStyle(item);
                return (
                  <tr
                    key={item.id}
                    className={`hover:bg-surface-base/50 ${rowClass}`}
                  >
                    <td className="px-6 py-4 font-medium">{index + 1}</td>
                    <td className="px-6 py-4 font-medium">
                      {item.requirement}
                    </td>
                    <td className="px-6 py-4">{item.documentNumber || "-"}</td>
                    <td className="px-6 py-4">{item.responsibility}</td>
                    <td className="px-6 py-4">
                      <span
                        className={`px-2 py-1 rounded-full text-xs font-bold ${status.color}`}
                      >
                        {status.label}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      {renderDate(
                        item.certifiedDate,
                        item.certifiedDateNotApplicable,
                      )}
                    </td>
                    <td className="px-6 py-4 font-medium">
                      {item.expiryDateNotApplicable
                        ? "Not Applicable"
                        : item.expiryDate
                          ? new Date(item.expiryDate).toLocaleDateString(
                              "en-GB",
                            )
                          : "Perpetual"}
                    </td>
                    <td className="px-6 py-4">{renderDocumentLink(item)}</td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => handleEdit(item)}
                          aria-label="Edit record"
                          className="p-1.5 hover:bg-primary-muted text-primary rounded-lg transition-colors"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setDeleteId(item.id);
                            setDeleteStep(1);
                          }}
                          aria-label="Delete record"
                          className="p-1.5 hover:bg-error-muted text-error rounded-lg transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal */}
      {showModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="ehs-register-editor bg-surface-card w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b flex justify-between items-center bg-surface-base">
              <h3 className="font-bold text-lg">
                {editingId ? "Update" : "Add"} Compliance Data
              </h3>
              <button onClick={() => setShowModal(false)} aria-label="Close form">
                <X className="w-5 h-5 text-text-muted" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-bold text-text-secondary mb-1">
                  Requirement
                </label>
                <input
                  type="text"
                  required
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                  value={formData.requirement}
                  onChange={(e) =>
                    setFormData({ ...formData, requirement: e.target.value })
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Document Number
                  </label>
                  <input
                    type="text"
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.documentNumber}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        documentNumber: e.target.value,
                      })
                    }
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Responsibility
                  </label>
                  <select
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.responsibility}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        responsibility: e.target.value,
                      })
                    }
                  >
                    <option value="Client">Client</option>
                    <option value="Contractor">Contractor</option>
                    <option value="PMC">PMC</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  {/* Status is auto-calculated mostly, but allow manual override if needed or just display dummy for now since backend stores it */}
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Status (Override)
                  </label>
                  <select
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.status}
                    onChange={(e) =>
                      setFormData({ ...formData, status: e.target.value })
                    }
                  >
                    <option value="Valid">Valid</option>
                    <option value="Expired">Expired</option>
                    <option value="Expiring Soon">Expiring Soon</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Certified Date
                  </label>
                  <input
                    type="date"
                    disabled={formData.certifiedDateNotApplicable}
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.certifiedDate}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        certifiedDate: e.target.value,
                      })
                    }
                  />
                  <label className="mt-2 flex items-center gap-2 text-xs font-bold text-text-secondary">
                    <input
                      type="checkbox"
                      checked={formData.certifiedDateNotApplicable}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          certifiedDateNotApplicable: e.target.checked,
                          certifiedDate: e.target.checked
                            ? ""
                            : formData.certifiedDate,
                        })
                      }
                    />
                    Not applicable
                  </label>
                </div>
                <div>
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Expiry Date
                  </label>
                  <input
                    type="date"
                    disabled={formData.expiryDateNotApplicable}
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.expiryDate}
                    onChange={(e) =>
                      setFormData({ ...formData, expiryDate: e.target.value })
                    }
                  />
                  <label className="mt-2 flex items-center gap-2 text-xs font-bold text-text-secondary">
                    <input
                      type="checkbox"
                      checked={formData.expiryDateNotApplicable}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          expiryDateNotApplicable: e.target.checked,
                          expiryDate: e.target.checked
                            ? ""
                            : formData.expiryDate,
                        })
                      }
                    />
                    Not applicable
                  </label>
                  <p className="text-xs text-text-disabled mt-1">
                    Leave blank if perpetual
                  </p>
                </div>
              </div>
              <div>
                <label className="block text-sm font-bold text-text-secondary mb-1">
                  Supporting Document
                </label>
                <label className="flex items-center justify-between gap-3 px-3 py-2 border border-dashed rounded-lg cursor-pointer hover:bg-surface-base">
                  <span className="truncate text-sm text-text-secondary">
                    {documentFile?.name ||
                      formData.documentOriginalName ||
                      "Upload PDF or image"}
                  </span>
                  <Upload className="w-4 h-4 text-primary" />
                  <input
                    hidden
                    type="file"
                    accept=".pdf,image/jpeg,image/png,image/webp"
                    onChange={(e) => setDocumentFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>
              <div>
                <label className="block text-sm font-bold text-text-secondary mb-1">
                  Remarks
                </label>
                <textarea
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none h-20"
                  value={formData.remarks}
                  onChange={(e) =>
                    setFormData({ ...formData, remarks: e.target.value })
                  }
                />
              </div>
              <button
                type="submit"
                className="w-full bg-primary text-white py-2 rounded-lg font-bold hover:bg-primary-dark transition-colors flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4" />
                {editingId ? "Update Compliance" : "Add Compliance"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteStep > 0 && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-surface-card w-full max-w-sm rounded-2xl overflow-hidden shadow-2xl animate-in zoom-in-95 duration-200 p-6 text-center">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-8 h-8 text-error" />
            </div>
            <h3 className="text-lg font-bold text-text-primary mb-2">
              {deleteStep === 1
                ? "Delete Compliance Record?"
                : "Are you absolutely sure?"}
            </h3>
            <p className="text-sm text-text-muted mb-6">
              {deleteStep === 1
                ? "This action will remove this compliance record permanently."
                : "This action cannot be undone. Confirm deletion?"}
            </p>
            <div className="flex gap-3 justify-center">
              <button
                onClick={() => {
                  setDeleteStep(0);
                  setDeleteId(null);
                }}
                className="px-4 py-2 bg-surface-raised text-text-secondary rounded-lg font-bold hover:bg-gray-200 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() =>
                  deleteStep === 1 ? setDeleteStep(2) : handleDelete()
                }
                className="px-4 py-2 bg-red-600 text-white rounded-lg font-bold hover:bg-red-700 transition-colors"
              >
                {deleteStep === 1 ? "Yes, Delete" : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EhsLegalRegister;
