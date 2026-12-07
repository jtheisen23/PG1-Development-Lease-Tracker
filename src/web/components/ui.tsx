import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { formatDate } from "../../shared/dates";
import { REVIEW_PENDING, REVIEW_VERIFIED } from "../../shared/constants";

// ---------------------------------------------------------------- formatting
export const fmtDate = (iso: string | null | undefined) => (iso ? formatDate(iso) : "");
export const fmtMoney = (n: number | null | undefined, digits = 0) =>
  n == null ? "" : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits });
export const fmtNum = (n: number | null | undefined) => (n == null ? "" : n.toLocaleString("en-US"));
export function fmtDays(n: number | null | undefined): string {
  if (n == null) return "";
  if (n === 0) return "today";
  if (n < 0) return `${-n} day${n === -1 ? "" : "s"} ago`;
  return `in ${n} day${n === 1 ? "" : "s"}`;
}
/** "2026-12-06 14:03:11" (UTC, from SQLite) → local date and time. */
export function fmtStamp(s: string | null | undefined): string {
  if (!s) return "";
  const d = new Date(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
export const fmtBytes = (n: number | null | undefined) =>
  n == null ? "" : n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

// ---------------------------------------------------------------- chips
export function UrgencyChip({ value, days }: { value: string | null | undefined; days?: number | null }) {
  if (!value) return null;
  const passed = days != null && days < 0;
  const label = passed ? "Passed" : value;
  return <span className={`chip u-${passed ? "Passed" : value}`}>{label}</span>;
}

export function PriorityChip({ value, base }: { value: string; base?: string }) {
  return (
    <span className={`chip p-${value}`} title={base && base !== value ? `Set as ${base}; URGENT because the store's notice deadline or expiration is within 180 days` : undefined}>
      {value}
    </span>
  );
}

export function ReviewChip({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="chip neutral">Not reviewed</span>;
  if (value === REVIEW_VERIFIED) return <span className="chip ok">✓ Verified</span>;
  if (value === REVIEW_PENDING) return <span className="chip ai">AI-extracted · pending review</span>;
  return <span className="chip pending">{value}</span>;
}

export function StatusChip({ value }: { value: string }) {
  const cls = value === "done" || value === "Done" || value === "Resolved" ? "ok" : value === "error" ? "p-High" : value === "running" || value === "queued" || value === "In progress" ? "info" : "neutral";
  return <span className={`chip ${cls}`}>{value}</span>;
}

// ---------------------------------------------------------------- layout pieces
export function PageHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Loading({ what = "Loading" }: { what?: string }) {
  return <div className="empty">{what}…</div>;
}

/**
 * Shows a message with a Reload button instead of a blank screen when something on the page throws.
 * Give it a key (such as the path) so that moving to another page clears the error.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Page error:", error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="banner error" style={{ margin: 24 }}>
        <div className="grow">
          Something went wrong showing this page. Reload to try again; if it keeps happening, tell the admin what you clicked.
          <div className="small muted">{this.state.error.message}</div>
        </div>
        <button className="small" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="banner error">
      <div className="grow">{error}</div>
      {onRetry && (
        <button className="small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? " wide" : ""}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="link" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- toasts
interface Toast {
  id: number;
  text: string;
  error?: boolean;
}
const ToastCtx = createContext<{ ok: (t: string) => void; err: (t: string | Error) => void }>({ ok: () => {}, err: () => {} });
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const push = useCallback((text: string, error?: boolean) => {
    const id = nextId.current++;
    setItems((xs) => [...xs, { id, text, error }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), error ? 8000 : 3500);
  }, []);
  const value = useMemo(() => ({ ok: (t: string) => push(t), err: (t: string | Error) => push(typeof t === "string" ? t : t.message, true) }), [push]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast${t.error ? " error" : ""}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------- sorting
export type SortDir = "asc" | "desc";
export function useSort<T>(rows: T[], initial: { key: keyof T | string; dir?: SortDir }, getters: Partial<Record<string, (r: T) => unknown>> = {}) {
  const [key, setKey] = useState<string>(String(initial.key));
  const [dir, setDir] = useState<SortDir>(initial.dir ?? "asc");
  const sorted = useMemo(() => {
    const get = getters[key] ?? ((r: T) => (r as Record<string, unknown>)[key]);
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      if (va == null && vb == null) return 0;
      if (va == null || va === "") return 1; // blanks last
      if (vb == null || vb === "") return -1;
      const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
      return dir === "asc" ? c : -c;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, key, dir]);
  const th = (k: string, label: ReactNode, cls = "") => (
    <th
      className={`sortable ${cls}`}
      onClick={() => {
        if (k === key) setDir(dir === "asc" ? "desc" : "asc");
        else {
          setKey(k);
          setDir("asc");
        }
      }}
    >
      {label}
      {k === key ? (dir === "asc" ? " ▲" : " ▼") : ""}
    </th>
  );
  return { sorted, th };
}

export function matches(q: string, ...values: unknown[]): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return values.some((v) => v != null && String(v).toLowerCase().includes(needle));
}

export function ExternalLink({ href, children }: { href: string | null | undefined; children?: ReactNode }) {
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children ?? "Open"}
    </a>
  );
}

export function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}
