import { useState, type ReactNode } from "react";
import { Modal } from "./ui";

export interface FieldSpec {
  key: string;
  label: string;
  kind?: "text" | "textarea" | "date" | "number" | "select";
  options?: readonly string[];
  required?: boolean;
  placeholder?: string;
  hint?: string;
  full?: boolean;
}

interface Props {
  title: string;
  fields: FieldSpec[];
  initial?: Record<string, string>;
  submitLabel?: string;
  intro?: ReactNode;
  onClose: () => void;
  onSubmit: (values: Record<string, string>) => Promise<void>;
}

export function FormDialog({ title, fields, initial = {}, submitLabel = "Save", intro, onClose, onSubmit }: Props) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, initial[f.key] ?? ""])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const missing = fields.some((f) => f.required && !values[f.key]?.trim());
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onSubmit(values);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const input = (f: FieldSpec) => {
    const common = { value: values[f.key], placeholder: f.placeholder, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setValues({ ...values, [f.key]: e.target.value }) };
    if (f.kind === "textarea") return <textarea {...common} rows={3} />;
    if (f.kind === "select")
      return (
        <select {...common}>
          {!f.required && <option value="">—</option>}
          {f.required && !values[f.key] && <option value="">Choose…</option>}
          {(f.options ?? []).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    return <input {...common} type={f.kind === "date" ? "date" : "text"} inputMode={f.kind === "number" ? "decimal" : undefined} />;
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || missing} onClick={submit}>
            {submitLabel}
          </button>
        </>
      }
    >
      {intro && <div style={{ marginBottom: 12 }}>{intro}</div>}
      <div className="form-grid">
        {fields.map((f) => (
          <label key={f.key} className="field" style={f.full || f.kind === "textarea" ? { gridColumn: "1 / -1" } : undefined}>
            <span>
              {f.label}
              {f.required && " *"}
            </span>
            {input(f)}
            {f.hint && <small className="muted">{f.hint}</small>}
          </label>
        ))}
      </div>
      {err && (
        <div className="banner error" style={{ marginTop: 12 }}>
          {err}
        </div>
      )}
    </Modal>
  );
}
