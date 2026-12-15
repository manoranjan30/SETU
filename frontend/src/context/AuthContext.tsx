import React, { createContext, useContext, useState, useEffect } from "react";
import { useLocation } from "react-router-dom";
import api from "../api/axios";

interface User {
  id: number;
  username: string;
  displayName?: string;
  designation?: string | null;
  roles: string[];
  permissions: string[];
  project_ids?: number[];
  projectPermissions?: Record<string, string[]>;
  isTempUser?: boolean;
  vendor?: { id: number; name: string };
}

interface AuthContextType {
  user: User | null;
  login: (token: string, userData: User) => void;
  logout: () => void;
  isAuthenticated: boolean;
  isLoading: boolean;
  hasPermission: (permission: string) => boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const { pathname } = useLocation();
  const projectId = pathname.match(/\/(?:projects|project)\/(\d+)(?:\/|$)/)?.[1];

  useEffect(() => {
    const token = localStorage.getItem("token");
    const storedUser = localStorage.getItem("user");
    if (token && storedUser) {
      setUser(JSON.parse(storedUser));
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (!user?.isTempUser) return;
    let current = true;
    api.get<User>("/auth/profile").then(({ data }) => {
      if (!current) return;
      setUser((previous) => previous?.id === data.id ? { ...previous, ...data } : previous);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [user?.id, user?.isTempUser, projectId]);

  const login = (token: string, userData: User) => {
    localStorage.setItem("token", token);
    localStorage.setItem("user", JSON.stringify(userData));
    setUser(userData);
    window.dispatchEvent(new CustomEvent("setu-auth-changed"));
  };

  const logout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setUser(null);
    window.dispatchEvent(new CustomEvent("setu-auth-changed"));
  };

  const hasPermission = (permission: string) => {
    if (!user) return false;
    if (user.isTempUser && projectId && user.projectPermissions) {
      return user.projectPermissions[projectId]?.includes(permission) ?? false;
    }
    // Optimization: Admin role bypass
    if (user.roles.includes("Admin")) return true;
    return user.permissions.includes(permission);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        login,
        logout,
        isAuthenticated: !!user,
        isLoading,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
};
