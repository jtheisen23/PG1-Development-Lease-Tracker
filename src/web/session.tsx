import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { canEdit, canVerify, isAdmin, type Role } from "../shared/constants";
import type { SessionUser } from "../shared/types";
import { api, onUnauthorized } from "./api";

export interface Meta {
  today: string;
  timezone: string;
  doc_types: string[];
  doc_categories: string[];
  issue_types: string[];
  priorities: string[];
  cleanup_statuses: string[];
  event_types: string[];
  portfolio_statuses: string[];
  review_pending: string;
  review_verified: string;
  roles: Record<Role, string>;
  extraction: { mode: "claude" | "fixture"; model: string; configured: boolean };
}

interface SessionState {
  user: SessionUser | null;
  needsSetup: boolean;
  meta: Meta | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  can: { edit: boolean; verify: boolean; admin: boolean };
}

const Ctx = createContext<SessionState | null>(null);

export function useSession(): SessionState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession outside provider");
  return s;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const me = await api.get<{ user: SessionUser | null; needsSetup: boolean }>("/auth/me");
      setUser(me.user);
      setNeedsSetup(me.needsSetup);
      if (me.user && !me.user.must_change_password) setMeta(await api.get<Meta>("/meta"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh().catch(() => {});
    return onUnauthorized(() => setUser(null));
  }, [refresh]);

  const logout = useCallback(async () => {
    await api.post("/auth/logout").catch(() => {});
    setUser(null);
  }, []);

  const role = user?.role;
  const value: SessionState = {
    user,
    needsSetup,
    meta,
    loading,
    refresh,
    logout,
    can: { edit: !!role && canEdit(role), verify: !!role && canVerify(role), admin: !!role && isAdmin(role) },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
