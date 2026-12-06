import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useSession } from "../session";

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, onSubmit };
}

export function LoginPage() {
  const { refresh } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api.post("/auth/login", { email, password });
    await refresh();
  });
  return (
    <div className="auth">
      <div className="box">
        <h1>PG1 Lease Tracker</h1>
        <div className="muted">Sign in to continue.</div>
        <form onSubmit={onSubmit}>
          <label className="field">
            <span>Email</span>
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <label className="field">
            <span>Password</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <div className="banner error">{error}</div>}
          <button className="primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <div className="muted small">Forgot your password? Ask an admin to reset it.</div>
        </form>
      </div>
    </div>
  );
}

export function SetupPage() {
  const { refresh } = useSession();
  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "", setup_code: "" });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (form.password !== form.confirm) throw new Error("The passwords do not match.");
    await api.post("/auth/setup", form);
    await refresh();
  });
  return (
    <div className="auth">
      <div className="box">
        <h1>Set up the tracker</h1>
        <div className="muted">Create the first admin account. You can add the rest of the team afterwards.</div>
        <form onSubmit={onSubmit}>
          <label className="field">
            <span>Your name</span>
            <input value={form.name} onChange={set("name")} required autoFocus />
          </label>
          <label className="field">
            <span>Email</span>
            <input type="email" autoComplete="username" value={form.email} onChange={set("email")} required />
          </label>
          <label className="field">
            <span>Password (at least 10 characters)</span>
            <input type="password" autoComplete="new-password" value={form.password} onChange={set("password")} required minLength={10} />
          </label>
          <label className="field">
            <span>Confirm password</span>
            <input type="password" autoComplete="new-password" value={form.confirm} onChange={set("confirm")} required />
          </label>
          <label className="field">
            <span>Setup code (if one was configured)</span>
            <input value={form.setup_code} onChange={set("setup_code")} autoComplete="off" />
          </label>
          {error && <div className="banner error">{error}</div>}
          <button className="primary" disabled={busy}>
            {busy ? "Creating…" : "Create admin account"}
          </button>
        </form>
      </div>
    </div>
  );
}

export function ChangePasswordForm({ onDone }: { onDone: () => void | Promise<void> }) {
  const [form, setForm] = useState({ current: "", next: "", confirm: "" });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (form.next !== form.confirm) throw new Error("The new passwords do not match.");
    await api.post("/auth/change-password", { current: form.current, next: form.next });
    setForm({ current: "", next: "", confirm: "" });
    await onDone();
  });
  return (
    <form onSubmit={onSubmit} className="stack" style={{ maxWidth: 360 }}>
      <label className="field">
        <span>Current password</span>
        <input type="password" autoComplete="current-password" value={form.current} onChange={set("current")} required />
      </label>
      <label className="field">
        <span>New password (at least 10 characters)</span>
        <input type="password" autoComplete="new-password" value={form.next} onChange={set("next")} required minLength={10} />
      </label>
      <label className="field">
        <span>Confirm new password</span>
        <input type="password" autoComplete="new-password" value={form.confirm} onChange={set("confirm")} required />
      </label>
      {error && <div className="banner error">{error}</div>}
      <div>
        <button className="primary" disabled={busy}>
          {busy ? "Saving…" : "Change password"}
        </button>
      </div>
    </form>
  );
}

export function ChangePasswordPage({ forced }: { forced?: boolean }) {
  const { refresh, logout } = useSession();
  return (
    <div className="auth">
      <div className="box">
        <h1>Choose a new password</h1>
        {forced && <div className="muted">An admin set a temporary password for you. Pick your own before continuing.</div>}
        <div className="spacer" />
        <ChangePasswordForm onDone={refresh} />
        <div className="spacer" />
        <button className="link small" onClick={() => void logout()}>
          Sign out
        </button>
      </div>
    </div>
  );
}
