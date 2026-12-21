import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Outlet, useLocation } from "react-router-dom";
import Sidebar from "../components/layout/Sidebar";
import BackButton from "../components/common/BackButton";

const Dashboard = () => {
  const location = useLocation();
  const [showRouteLoader, setShowRouteLoader] = useState(false);
  const [routeTransitionPending, setRouteTransitionPending] = useState(false);
  const [activeRequestCount, setActiveRequestCount] = useState(0);
  const previousRouteKeyRef = useRef<string | null>(null);

  // Pages where we don't want a back button (top level)
  const hideBackBtn = [
    "/dashboard",
    "/dashboard/",
    "/dashboard/eps",
    "/dashboard/eps/",
  ].includes(location.pathname.toLowerCase());
  const routeSearchParams = new URLSearchParams(location.search);
  const routeOwnsScroll =
    /^\/dashboard\/projects\/\d+\/finishing\/?$/.test(location.pathname) ||
    location.pathname.toLowerCase().includes("/planning") &&
    ["mapper", "finishing"].includes(routeSearchParams.get("view") || "");

  useEffect(() => {
    const handleRouteLoadingStart = () => {
      setRouteTransitionPending(true);
      setShowRouteLoader(true);
    };
    const handleApiLoadingStop = () => {
      setActiveRequestCount((current) => Math.max(0, current - 1));
    };
    const handleApiLoadingStart = () => {
      setActiveRequestCount((current) => current + 1);
      setShowRouteLoader(true);
    };

    window.addEventListener("setu-route-loading-start", handleRouteLoadingStart);
    window.addEventListener("setu-api-loading-start", handleApiLoadingStart);
    window.addEventListener("setu-api-loading-stop", handleApiLoadingStop);
    return () => {
      window.removeEventListener(
        "setu-route-loading-start",
        handleRouteLoadingStart,
      );
      window.removeEventListener("setu-api-loading-start", handleApiLoadingStart);
      window.removeEventListener("setu-api-loading-stop", handleApiLoadingStop);
    };
  }, []);

  useEffect(() => {
    const routeKey = `${location.pathname}${location.search}${location.hash}`;

    if (previousRouteKeyRef.current === null) {
      previousRouteKeyRef.current = routeKey;
      return;
    }

    if (previousRouteKeyRef.current === routeKey) {
      return;
    }

    previousRouteKeyRef.current = routeKey;

    const hideTimer = window.setTimeout(() => {
      setRouteTransitionPending(false);
    }, 350);

    return () => window.clearTimeout(hideTimer);
  }, [location.hash, location.pathname, location.search]);

  useEffect(() => {
    setShowRouteLoader(routeTransitionPending || activeRequestCount > 0);
  }, [activeRequestCount, routeTransitionPending]);

  return (
    <div className="ui-shell flex h-screen">
      <Sidebar />
      <main className="relative flex-1 flex flex-col overflow-hidden ui-animate-page">
        {!hideBackBtn && (
          <div className="ui-page-header px-6 py-2 flex items-center shadow-sm">
            <BackButton />
          </div>
        )}
        <div
          className={`min-h-0 flex-1 ${
            routeOwnsScroll ? "overflow-hidden" : "overflow-y-auto"
          }`}
        >
          <Outlet />
        </div>
        {showRouteLoader && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-surface-base/72 backdrop-blur-[2px]">
            <div className="flex min-w-[220px] items-center gap-3 rounded-2xl border border-border-default bg-surface-card px-5 py-4 shadow-xl">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <div>
                <p className="text-sm font-semibold text-text-primary">
                  Loading page...
                </p>
                <p className="text-xs text-text-muted">
                  Please wait while we open the next screen.
                </p>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default Dashboard;
