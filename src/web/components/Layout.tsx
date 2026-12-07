import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { api } from "../api";
import { ErrorBoundary } from "./ui";
import { useSession } from "../session";

interface Counts {
  alerts: number;
  urgent: number;
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout, can, meta } = useSession();
  const [tabs, setTabs] = useState<string[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const loc = useLocation();

  useEffect(() => {
    api
      .get<{ tabs: { tab: string }[] }>("/tabs")
      .then((r) => setTabs(r.tabs.map((t) => t.tab)))
      .catch(() => {});
  }, [loc.pathname === "/import"]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const load = () =>
      api
        .get<{ alerts: unknown[]; cleanup_urgent: unknown[] }>("/reports/alerts")
        .then((r) => setCounts({ alerts: r.alerts.length, urgent: r.cleanup_urgent.length }))
        .catch(() => {});
    void load();
    const t = setInterval(load, 5 * 60_000);
    return () => clearInterval(t);
  }, [loc.pathname]);

  // Braces matter: newer browsers return a Promise from scrollTo, and React would call it as the cleanup.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);

  const link = (to: string, label: string, count?: number) => (
    <NavLink to={to} end={to === "/"}>
      <span>{label}</span>
      {!!count && <span className="count">{count}</span>}
    </NavLink>
  );

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#2a6a99" />
            <path d="M9 8h9a6 6 0 0 1 0 12h-5v4H9zm4 4v4h5a2 2 0 0 0 0-4z" fill="#fff" />
          </svg>
          <div>
            PG1 Lease Tracker
            <small>Development · leases & critical dates</small>
          </div>
        </div>
        <nav className="nav">
          <div className="nav-group">
            <div className="nav-group-title">Overview</div>
            {link("/", "Alerts", counts?.alerts)}
            {link("/review", "Monthly review")}
          </div>
          <div className="nav-group">
            <div className="nav-group-title">Tracker</div>
            {link("/locations", "Locations")}
            {link("/lease-terms", "Lease Terms")}
            {link("/critical-dates", "Critical Dates")}
            {link("/rent", "Rent Schedule")}
            {link("/documents", "Documents")}
            {link("/cleanup", "Mason Cleanup", counts?.urgent)}
          </div>
          {tabs.length > 0 && (
            <div className="nav-group">
              <div className="nav-group-title">Deals & sources</div>
              {tabs.map((t) => (
                <NavLink key={t} to={`/tabs/${encodeURIComponent(t)}`}>
                  <span>{t}</span>
                </NavLink>
              ))}
            </div>
          )}
          <div className="nav-group">
            <div className="nav-group-title">Admin</div>
            {can.admin && link("/import", "Import & export")}
            {!can.admin && link("/import", "Export")}
            {can.admin && link("/users", "Users")}
            {link("/activity", "Activity log")}
            {link("/settings", "Settings")}
          </div>
        </nav>
        <div className="sidebar-foot">
          <div>{user?.name || user?.email}</div>
          <div className="small">{user?.role}</div>
          {meta?.extraction.mode === "fixture" && (
            <div className="small" style={{ color: "#f5b971", marginTop: 6 }}>
              Demo extraction mode
            </div>
          )}
          <button className="link small" style={{ marginTop: 8 }} onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        <ErrorBoundary key={loc.pathname}>{children}</ErrorBoundary>
      </main>
    </div>
  );
}
