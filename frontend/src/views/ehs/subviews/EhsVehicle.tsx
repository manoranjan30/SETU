import { displayDate } from "../../../utils/display-date";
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

const EhsVehicle: React.FC<Props> = ({ projectId }) => {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [documentFile, setDocumentFile] = useState<File | null>(null);

  // Delete Confirmation State
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deleteStep, setDeleteStep] = useState(0);

  const [formData, setFormData] = useState({
    vehicleNumber: "",
    vehicleType: "",
    fitnessCertDate: "",
    fitnessCertDateNotApplicable: false,
    insuranceDate: "",
    insuranceDateNotApplicable: false,
    pollutionDate: "",
    pollutionDateNotApplicable: false,
    isActive: true,
    remarks: "",
    documentUrl: "",
    documentOriginalName: "",
    documentMimeType: "",
    documentSize: null as number | null,
  });

  const [stats, setStats] = useState({
    total: 0,
    valid: 0,
    expiringSoon: 0,
    expired: 0,
  });

  useEffect(() => {
    fetchData();
  }, [projectId]);

  const fetchData = async () => {
    try {
      const response = await api.get(`/ehs/${projectId}/vehicles`);
      setData(response.data);
      calculateStats(response.data);
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  const getStatus = (date: string, notApplicable?: boolean) => {
    if (notApplicable) return "Not Applicable";
    if (!date) return "Valid"; // Assume valid if no date
    const today = new Date();
    const next30Days = new Date();
    next30Days.setDate(today.getDate() + 30);
    const d = new Date(date);

    if (d < today) return "Expired";
    if (d <= next30Days) return "Expiring Soon";
    return "Valid";
  };

  // Overall status is worst of individual statuses
  const getOverallStatus = (item: any) => {
    if (item.isActive === false) return "Not Applicable";
    const s1 = getStatus(
      item.fitnessCertDate,
      item.fitnessCertDateNotApplicable,
    );
    const s2 = getStatus(item.insuranceDate, item.insuranceDateNotApplicable);
    const s3 = getStatus(item.pollutionDate, item.pollutionDateNotApplicable);

    if (s1 === "Expired" || s2 === "Expired" || s3 === "Expired")
      return "Expired";
    if (
      s1 === "Expiring Soon" ||
      s2 === "Expiring Soon" ||
      s3 === "Expiring Soon"
    )
      return "Expiring Soon";
    return "Valid";
  };

  const calculateStats = (items: any[]) => {
    let valid = 0;
    let expiringSoon = 0;
    let expired = 0;

    const activeItems = items.filter((item) => item.isActive !== false);
    activeItems.forEach((item) => {
      const overall = getOverallStatus(item);
      if (overall === "Expired") expired++;
      else if (overall === "Expiring Soon") expiringSoon++;
      else valid++;
    });

    setStats({ total: activeItems.length, valid, expiringSoon, expired });
  };

  const StatusBadge = ({ status }: { status: string }) => {
    let color = "bg-green-100 text-green-700";
    if (status === "Expired") color = "bg-red-100 text-red-700";
    if (status === "Expiring Soon") color = "bg-orange-100 text-orange-700";
    if (status === "Not Applicable") color = "bg-gray-200 text-gray-700";

    return (
      <span className={`px-2 py-1 rounded-full text-xs font-bold ${color}`}>
        {status}
      </span>
    );
  };

  const handleEdit = (item: any) => {
    setFormData({
      vehicleNumber: item.vehicleNumber,
      vehicleType: item.vehicleType,
      fitnessCertDate: item.fitnessCertDate || "",
      fitnessCertDateNotApplicable: Boolean(
        item.fitnessCertDateNotApplicable,
      ),
      insuranceDate: item.insuranceDate || "",
      insuranceDateNotApplicable: Boolean(item.insuranceDateNotApplicable),
      pollutionDate: item.pollutionDate || "",
      pollutionDateNotApplicable: Boolean(item.pollutionDateNotApplicable),
      isActive: item.isActive !== false,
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
      await api.delete(`/ehs/vehicles/${deleteId}`);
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
        ? await uploadEhsDocument(documentFile, "vehicle")
        : {};
      const payload = {
        ...formData,
        ...uploaded,
        fitnessCertDate: formData.fitnessCertDateNotApplicable
          ? null
          : formData.fitnessCertDate,
        insuranceDate: formData.insuranceDateNotApplicable
          ? null
          : formData.insuranceDate,
        pollutionDate: formData.pollutionDateNotApplicable
          ? null
          : formData.pollutionDate,
        projectId,
      };

      if (editingId) {
        await api.put(`/ehs/vehicles/${editingId}`, payload);
      } else {
        await api.post(`/ehs/${projectId}/vehicles`, payload);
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
      vehicleNumber: "",
      vehicleType: "",
      fitnessCertDate: "",
      fitnessCertDateNotApplicable: false,
      insuranceDate: "",
      insuranceDateNotApplicable: false,
      pollutionDate: "",
      pollutionDateNotApplicable: false,
      isActive: true,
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
    return date ? displayDate(date) : "-";
  };

  if (loading) return <div>Loading...</div>;

  return (
    <div className="ehs-register space-y-6">
      {/* Stats Cards */}
      <div className="ehs-register-summary grid grid-cols-1 md:grid-cols-4 gap-6">
        <div className="bg-surface-card p-6 rounded-2xl border border-border-subtle shadow-sm flex items-center justify-between">
          <div>
            <p className="text-sm text-text-muted mb-1">Total</p>
            <p className="text-3xl font-black text-text-primary">
              {stats.total}
            </p>
          </div>
        </div>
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
            <p className="text-sm text-text-muted mb-1">Expiring Soon</p>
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
          <h3 className="font-bold text-text-primary">Vehicle Register</h3>
          <button
            onClick={() => {
              setEditingId(null);
              resetForm();
              setShowModal(true);
            }}
            className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-lg text-sm font-bold hover:bg-primary-dark transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add Vehicle
          </button>
        </div>
        <div className="ehs-register-table-scroll overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-surface-base text-xs font-bold uppercase text-text-muted">
              <tr>
                <th className="px-6 py-4">SI</th>
                <th className="px-6 py-4">Vehicle Number</th>
                <th className="px-6 py-4">Type</th>
                <th className="px-6 py-4">Fitness Cert</th>
                <th className="px-6 py-4">Fitness Status</th>
                <th className="px-6 py-4">Insurance</th>
                <th className="px-6 py-4">Insurance Status</th>
                <th className="px-6 py-4">Pollution</th>
                <th className="px-6 py-4">Pollution Status</th>
                <th className="px-6 py-4">Overall Status</th>
                <th className="px-6 py-4">Site Status</th>
                <th className="px-6 py-4">Document</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.map((item, index) => {
                const inactive = item.isActive === false;
                const fitnessStatus = inactive
                  ? "Not Applicable"
                  : getStatus(
                      item.fitnessCertDate,
                      item.fitnessCertDateNotApplicable,
                    );
                const insuranceStatus = inactive
                  ? "Not Applicable"
                  : getStatus(
                      item.insuranceDate,
                      item.insuranceDateNotApplicable,
                    );
                const pollutionStatus = inactive
                  ? "Not Applicable"
                  : getStatus(
                      item.pollutionDate,
                      item.pollutionDateNotApplicable,
                    );
                const overallStatus = getOverallStatus(item);

                return (
                  <tr
                    key={item.id}
                    className={`hover:bg-surface-base/50 ${
                      inactive ? "opacity-70" : ""
                    }`}
                  >
                    <td className="px-6 py-4 font-medium">{index + 1}</td>
                    <td className="px-6 py-4 font-medium">
                      {item.vehicleNumber}
                    </td>
                    <td className="px-6 py-4">{item.vehicleType}</td>

                    <td className="px-6 py-4">
                      {renderDate(
                        item.fitnessCertDate,
                        item.fitnessCertDateNotApplicable,
                      )}
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={fitnessStatus} />
                    </td>

                    <td className="px-6 py-4">
                      {renderDate(
                        item.insuranceDate,
                        item.insuranceDateNotApplicable,
                      )}
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={insuranceStatus} />
                    </td>

                    <td className="px-6 py-4">
                      {renderDate(
                        item.pollutionDate,
                        item.pollutionDateNotApplicable,
                      )}
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={pollutionStatus} />
                    </td>

                    <td className="px-6 py-4 font-bold">
                      <StatusBadge status={overallStatus} />
                    </td>
                    <td className="px-6 py-4">
                      <span
                        className={`px-2 py-1 rounded-full text-xs font-bold ${
                          item.isActive !== false
                            ? "bg-green-100 text-green-700"
                            : "bg-gray-200 text-gray-700"
                        }`}
                      >
                        {item.isActive !== false ? "Active" : "Inactive"}
                      </span>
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
                {editingId ? "Update" : "Add"} Vehicle
              </h3>
              <button onClick={() => setShowModal(false)} aria-label="Close form">
                <X className="w-5 h-5 text-text-muted" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Vehicle Number
                  </label>
                  <input
                    type="text"
                    required
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.vehicleNumber}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        vehicleNumber: e.target.value,
                      })
                    }
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-text-secondary mb-1">
                    Type
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Tractor, Crane"
                    className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                    value={formData.vehicleType}
                    onChange={(e) =>
                      setFormData({ ...formData, vehicleType: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Fitness Cert Date
                  </label>
                  <input
                    type="date"
                    disabled={formData.fitnessCertDateNotApplicable}
                    className="w-full px-2 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none text-sm"
                    value={formData.fitnessCertDate}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        fitnessCertDate: e.target.value,
                      })
                    }
                  />
                  <label className="mt-2 flex items-center gap-2 text-xs font-bold text-text-secondary">
                    <input
                      type="checkbox"
                      checked={formData.fitnessCertDateNotApplicable}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          fitnessCertDateNotApplicable: e.target.checked,
                          fitnessCertDate: e.target.checked
                            ? ""
                            : formData.fitnessCertDate,
                        })
                      }
                    />
                    Not applicable
                  </label>
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Insurance Date
                  </label>
                  <input
                    type="date"
                    disabled={formData.insuranceDateNotApplicable}
                    className="w-full px-2 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none text-sm"
                    value={formData.insuranceDate}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        insuranceDate: e.target.value,
                      })
                    }
                  />
                  <label className="mt-2 flex items-center gap-2 text-xs font-bold text-text-secondary">
                    <input
                      type="checkbox"
                      checked={formData.insuranceDateNotApplicable}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          insuranceDateNotApplicable: e.target.checked,
                          insuranceDate: e.target.checked
                            ? ""
                            : formData.insuranceDate,
                        })
                      }
                    />
                    Not applicable
                  </label>
                </div>
                <div>
                  <label className="block text-xs font-bold text-text-secondary mb-1">
                    Pollution Date
                  </label>
                  <input
                    type="date"
                    disabled={formData.pollutionDateNotApplicable}
                    className="w-full px-2 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none text-sm"
                    value={formData.pollutionDate}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        pollutionDate: e.target.value,
                      })
                    }
                  />
                  <label className="mt-2 flex items-center gap-2 text-xs font-bold text-text-secondary">
                    <input
                      type="checkbox"
                      checked={formData.pollutionDateNotApplicable}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          pollutionDateNotApplicable: e.target.checked,
                          pollutionDate: e.target.checked
                            ? ""
                            : formData.pollutionDate,
                        })
                      }
                    />
                    Not applicable
                  </label>
                </div>
              </div>
              <div>
                <label className="block text-sm font-bold text-text-secondary mb-1">
                  Site Status
                </label>
                <select
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-600/20 outline-none"
                  value={formData.isActive ? "active" : "inactive"}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      isActive: e.target.value === "active",
                    })
                  }
                >
                  <option value="active">Active at site</option>
                  <option value="inactive">Inactive / Removed from site</option>
                </select>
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
                {editingId ? "Update Vehicle" : "Add Vehicle"}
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
                ? "Delete Vehicle?"
                : "Are you absolutely sure?"}
            </h3>
            <p className="text-sm text-text-muted mb-6">
              {deleteStep === 1
                ? "This action will remove this vehicle record permanently."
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

export default EhsVehicle;
