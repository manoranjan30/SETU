import React, { useEffect, useMemo, useState } from "react";
import api from "../api/axios";
import { Plus, Trash, Edit, X, Search, Lock } from "lucide-react";
import Modal from "../components/common/Modal";
import { useTheme } from "../context/ThemeContext";
import "./admin/admin-clean.css";

interface User {
  id: number;
  username: string;
  roles: { id: number; name: string }[];
  permissions?: { id: number; permissionCode: string; permissionName: string }[];
  isActive: boolean;
}

interface Role {
  id: number;
  name: string;
}

interface Permission {
  id: number;
  permissionCode: string;
  permissionName: string;
  moduleName: string;
}

function getApiErrorMessage(error: unknown, fallback: string) {
  if (
    typeof error === "object" &&
    error !== null &&
    "response" in error &&
    typeof (error as { response?: { data?: { message?: unknown } } }).response
      ?.data?.message === "string"
  ) {
    return (error as { response: { data: { message: string } } }).response.data
      .message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

const UserManagement = () => {
  const { cleanDashboard: cleanEnabled } = useTheme();
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [selectedRoles, setSelectedRoles] = useState<number[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [selectedPermissionIds, setSelectedPermissionIds] = useState<number[]>(
    [],
  );
  const [permissionSearch, setPermissionSearch] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [passwordUser, setPasswordUser] = useState<User | null>(null);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [forceChangeOnNextLogin, setForceChangeOnNextLogin] = useState(false);
  const [passwordUpdating, setPasswordUpdating] = useState(false);

  useEffect(() => {
    fetchUsers();
    fetchRoles();
    fetchPermissions();
  }, []);

  const fetchUsers = async () => {
    try {
      const res = await api.get("/users");
      setUsers(res.data);
    } catch {
      console.error("Failed to fetch users");
    }
  };

  const fetchRoles = async () => {
    try {
      const res = await api.get("/roles");
      setRoles(res.data);
    } catch {
      console.error("Failed to fetch roles");
    }
  };

  const fetchPermissions = async () => {
    try {
      const res = await api.get("/permissions");
      setPermissions(res.data);
    } catch {
      console.error("Failed to fetch permissions");
    }
  };

  const filteredPermissions = useMemo(() => {
    const query = permissionSearch.trim().toLowerCase();
    if (!query) return permissions;
    return permissions.filter(
      (permission) =>
        permission.permissionCode.toLowerCase().includes(query) ||
        permission.permissionName.toLowerCase().includes(query) ||
        permission.moduleName.toLowerCase().includes(query),
    );
  }, [permissionSearch, permissions]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        username,
        password: password || undefined, // Send undefined if empty during edit to avoid overwrite
        roles: selectedRoles,
        permissionIds: selectedPermissionIds,
        isActive,
      };

      if (editingUser) {
        await api.put(`/users/${editingUser.id}`, payload);
      } else {
        if (!password) {
          alert("Password is required for new users");
          return;
        }
        await api.post("/users", { ...payload, password });
      }

      resetForm();
      fetchUsers();
    } catch (error) {
      alert(getApiErrorMessage(error, "Failed to save user"));
    }
  };

  const startEdit = (user: User) => {
    setEditingUser(user);
    setUsername(user.username);
    setPassword(""); // Don't populate password
    setSelectedRoles(user.roles.map((r) => r.id));
    setSelectedPermissionIds(
      user.permissions?.map((permission) => permission.id) || [],
    );
    setIsActive(user.isActive);
  };

  const resetForm = () => {
    setEditingUser(null);
    setUsername("");
    setPassword("");
    setSelectedRoles([]);
    setSelectedPermissionIds([]);
    setPermissionSearch("");
    setIsActive(true);
  };

  const handleDelete = async (id: number) => {
    if (!confirm("Are you sure?")) return;
    try {
      await api.delete(`/users/${id}`);
      fetchUsers();
    } catch (error) {
      alert(getApiErrorMessage(error, "Failed to delete user"));
    }
  };

  const openPasswordModal = (user: User) => {
    setPasswordUser(user);
    setNewPassword("");
    setConfirmNewPassword("");
    setForceChangeOnNextLogin(false);
    setPasswordModalOpen(true);
  };

  const closePasswordModal = () => {
    setPasswordModalOpen(false);
    setPasswordUser(null);
    setNewPassword("");
    setConfirmNewPassword("");
    setForceChangeOnNextLogin(false);
  };

  const handleAdminPasswordUpdate = async () => {
    if (!passwordUser) return;
    if (newPassword.length < 8) {
      alert("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      alert("New password and confirmation do not match.");
      return;
    }

    try {
      setPasswordUpdating(true);
      await api.put(`/users/${passwordUser.id}/password`, {
        newPassword,
        forceChangeOnNextLogin,
      });
      alert(
        forceChangeOnNextLogin
          ? `Password reset for ${passwordUser.username}. They must change it on next login.`
          : `Password updated for ${passwordUser.username}.`,
      );
      closePasswordModal();
    } catch (error) {
      alert(getApiErrorMessage(error, "Failed to update user password"));
    } finally {
      setPasswordUpdating(false);
    }
  };

  const toggleRole = (roleId: number) => {
    setSelectedRoles((prev) =>
      prev.includes(roleId)
        ? prev.filter((id) => id !== roleId)
        : [...prev, roleId],
    );
  };

  const togglePermission = (permissionId: number) => {
    setSelectedPermissionIds((prev) =>
      prev.includes(permissionId)
        ? prev.filter((id) => id !== permissionId)
        : [...prev, permissionId],
    );
  };

  return (
    <div className={cleanEnabled ? "admin-clean admin-clean-directory" : undefined}>
      <h2 className="text-2xl font-bold mb-4">User Management</h2>

      <div className="admin-user-editor bg-surface-card p-6 rounded shadow mb-6">
        <div className="admin-clean-toolbar flex justify-between items-center mb-4">
          <h3 className="text-lg font-semibold">
            {editingUser ? "Edit User" : "Create New User"}
          </h3>
          {editingUser && (
            <button
              onClick={resetForm}
              className="text-text-muted hover:text-text-secondary flex items-center text-sm"
            >
              <X className="w-4 h-4 mr-1" /> Cancel Edit
            </button>
          )}
        </div>
        <form onSubmit={handleSubmit} className="flex flex-col gap-6">
          <div className="flex gap-6">
            <div className="flex-1">
              <label className="block text-sm font-medium text-text-secondary">
                Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1 block w-full border border-border-strong rounded-md shadow-sm p-2"
                required
              />
            </div>
            <div className="flex-1">
              <label className="block text-sm font-medium text-text-secondary">
                Password {editingUser && "(Leave blank to keep current)"}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 block w-full border border-border-strong rounded-md shadow-sm p-2"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-text-secondary mb-2">
              Assign Roles
            </label>
            <div className="flex gap-2 flex-wrap">
              {roles.map((role) => (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => toggleRole(role.id)}
                  aria-pressed={selectedRoles.includes(role.id)}
                  className={`px-3 py-1 rounded-full text-sm border font-medium transition-colors ${selectedRoles.includes(role.id) ? "bg-primary text-white border-primary" : "bg-surface-raised text-text-secondary border-border-strong hover:bg-gray-200"}`}
                >
                  {role.name}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <label className="block text-sm font-medium text-text-secondary">
                Special Permissions
              </label>
              <span className="text-xs text-text-muted">
                Adds permissions directly to this user beyond assigned roles
              </span>
            </div>
            <div className="rounded-xl border border-border-default bg-surface-base p-3">
              <div className="relative mb-3">
                <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-text-disabled" />
                <input
                  type="text"
                  value={permissionSearch}
                  onChange={(e) => setPermissionSearch(e.target.value)}
                  placeholder="Search permissions by code, name, or module"
                  className="block w-full rounded-md border border-border-strong bg-surface-card py-2 pl-9 pr-3 shadow-sm"
                />
              </div>
              <div className="mb-3 flex flex-wrap gap-2">
                {selectedPermissionIds.length === 0 ? (
                  <span className="text-xs text-text-muted">
                    No direct permissions selected.
                  </span>
                ) : (
                  permissions
                    .filter((permission) =>
                      selectedPermissionIds.includes(permission.id),
                    )
                    .map((permission) => (
                      <span
                        key={permission.id}
                        className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
                      >
                        {permission.permissionCode}
                      </span>
                    ))
                )}
              </div>
              <div className="max-h-72 space-y-2 overflow-auto pr-1">
                {filteredPermissions.map((permission) => (
                  <label
                    key={permission.id}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border border-border-subtle bg-surface-card px-3 py-2"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPermissionIds.includes(permission.id)}
                      onChange={() => togglePermission(permission.id)}
                      className="mt-1"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-text-primary">
                        {permission.permissionName}
                      </div>
                      <div className="text-xs text-text-muted">
                        {permission.permissionCode}
                      </div>
                      <div className="text-[11px] uppercase tracking-wide text-text-disabled">
                        {permission.moduleName}
                      </div>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center">
            <label className="flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="sr-only peer"
              />
              <div className="relative w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-surface-card after:border-border-strong after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
              <span className="ms-3 text-sm font-medium text-text-primary">
                {isActive ? "User Active" : "User Deactivated"}
              </span>
            </label>
          </div>

          <button
            type="submit"
            className={`self-start text-white px-6 py-2 rounded flex items-center ${editingUser ? "bg-primary hover:bg-primary-dark" : "bg-green-600 hover:bg-green-700"}`}
          >
            {editingUser ? (
              <Edit className="w-4 h-4 mr-1" />
            ) : (
              <Plus className="w-4 h-4 mr-1" />
            )}
            {editingUser ? "Update User" : "Create User"}
          </button>
        </form>
      </div>

      <div className="admin-table-frame bg-surface-card rounded shadow overflow-hidden">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-surface-base">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
                ID
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
                Username
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
                Roles
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
                Special Permissions
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
                Status
              </th>
              <th className="px-6 py-3 text-right text-xs font-medium text-text-muted uppercase tracking-wider">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="bg-surface-card divide-y divide-gray-200">
            {users.map((user) => (
              <tr key={user.id}>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-text-muted">
                  {user.id}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-text-primary">
                  {user.username}
                </td>
                <td className="px-6 py-4 text-sm text-text-muted">
                  {user.roles &&
                    user.roles.map((r) => (
                      <span
                        key={r.id}
                        className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-800 mr-1"
                      >
                        {r.name}
                      </span>
                    ))}
                </td>
                <td className="px-6 py-4 text-sm text-text-muted">
                  {user.permissions?.length ? (
                    <>
                      {user.permissions.slice(0, 3).map((permission) => (
                        <span
                          key={permission.id}
                          className="mr-1 inline-flex items-center rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700"
                        >
                          {permission.permissionCode}
                        </span>
                      ))}
                      {user.permissions.length > 3 && (
                        <span className="text-xs text-text-disabled">
                          +{user.permissions.length - 3} more
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-xs text-text-disabled">None</span>
                  )}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-text-muted">
                  <span
                    className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${user.isActive ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}
                  >
                    {user.isActive ? "Active" : "Inactive"}
                  </span>
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                  <button
                    onClick={() => openPasswordModal(user)}
                    className="text-amber-600 hover:text-amber-800 mr-4"
                    title="Change password"
                  >
                    <Lock className="w-4 h-4" />
                  </button>
                  {user.username !== "admin" && (
                    <>
                      <button
                        onClick={() => startEdit(user)}
                        className="text-primary hover:text-blue-900 mr-4"
                      >
                        <Edit className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDelete(user.id)}
                        className="text-error hover:text-red-900"
                      >
                        <Trash className="w-4 h-4" />
                      </button>
                    </>
                  )}
                  {user.username === "admin" && (
                    <span className="text-text-disabled text-xs italic">
                      System User
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal
        isOpen={passwordModalOpen}
        onClose={closePasswordModal}
        title={`Update Password${passwordUser ? `: ${passwordUser.username}` : ""}`}
        size="medium"
        appearanceClassName={cleanEnabled ? "admin-clean admin-clean-dialog" : undefined}
      >
        <div className="space-y-5">
          <p className="text-sm text-text-muted">
            Set a new password for this user. If you enable the reset option,
            the user will be required to change it after their next login.
          </p>

          <div>
            <label className="block text-sm font-medium text-text-secondary">
              New Password
            </label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1 block w-full border border-border-strong rounded-md shadow-sm p-2"
              placeholder="Minimum 8 characters"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-text-secondary">
              Confirm New Password
            </label>
            <input
              type="password"
              value={confirmNewPassword}
              onChange={(e) => setConfirmNewPassword(e.target.value)}
              className="mt-1 block w-full border border-border-strong rounded-md shadow-sm p-2"
              placeholder="Re-enter password"
            />
          </div>

          <label className="flex items-center gap-3 rounded-lg border border-border-default bg-surface-base px-4 py-3">
            <input
              type="checkbox"
              checked={forceChangeOnNextLogin}
              onChange={(e) => setForceChangeOnNextLogin(e.target.checked)}
            />
            <div>
              <div className="text-sm font-medium text-text-primary">
                Force password change on next login
              </div>
              <div className="text-xs text-text-muted">
                Use this when you are resetting the password temporarily.
              </div>
            </div>
          </label>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={closePasswordModal}
              className="rounded-lg border border-border-default px-4 py-2 text-sm font-medium text-text-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAdminPasswordUpdate}
              disabled={passwordUpdating}
              className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
            >
              {passwordUpdating ? "Updating..." : "Save Password"}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default UserManagement;
