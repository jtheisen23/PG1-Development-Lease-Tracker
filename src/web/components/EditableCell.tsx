// Click-to-edit cell. Enter (or leaving the field) saves, Escape cancels.

import { useRef, useState, type ReactNode } from "react";
import { useToast } from "./ui";

type Kind = "text" | "textarea" | "date" | "number" | "select";

interface Props {
  value: string | number | null | undefined;
  kind?: Kind;
  options?: readonly string[];
  display?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  allowBlank?: boolean;
  onSave: (value: string | null) => Promise<unknown>;
}

export function EditableCell({ value, kind = "text", options, display, placeholder = "—", disabled, allowBlank = true, onSave }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const toast = useToast();

  if (disabled) {
    return <span>{display ?? (value == null || value === "" ? <span className="muted">{placeholder}</span> : String(value))}</span>;
  }

  const start = () => {
    setDraft(value == null ? "" : String(value));
    setEditing(true);
  };
  const commit = async (raw: string = draft) => {
    if (inFlight.current) return;
    const next = raw.trim() === "" ? null : kind === "textarea" ? raw : raw.trim();
    const cur = value == null || value === "" ? null : String(value);
    if (next === cur) return setEditing(false);
    if (next === null && !allowBlank) {
      toast.err("This field cannot be blank.");
      return;
    }
    setSaving(true);
    inFlight.current = true;
    try {
      await onSave(next);
      setEditing(false);
    } catch (e) {
      toast.err(e as Error);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };
  const onKey = (e: { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault(): void }) => {
    if (e.key === "Escape") setEditing(false);
    if (e.key === "Enter" && (kind !== "textarea" || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void commit();
    }
  };

  if (!editing) {
    const blank = value == null || value === "";
    return (
      <span
        className={`cell-edit${blank ? " blank" : ""}`}
        role="button"
        tabIndex={0}
        title="Click to edit"
        onClick={start}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), start())}
      >
        {blank ? placeholder : (display ?? String(value))}
      </span>
    );
  }

  const common = { autoFocus: true, value: draft, disabled: saving, className: "cell-input", onKeyDown: onKey, onBlur: () => void commit() };
  if (kind === "select") {
    return (
      <select
        {...common}
        onChange={(e) => {
          setDraft(e.target.value);
          void commit(e.target.value);
        }}
      >
        {allowBlank && <option value="">—</option>}
        {(options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  if (kind === "textarea") return <textarea {...common} rows={3} onChange={(e) => setDraft(e.target.value)} />;
  return <input {...common} type={kind === "date" ? "date" : kind === "number" ? "text" : "text"} inputMode={kind === "number" ? "decimal" : undefined} onChange={(e) => setDraft(e.target.value)} />;
}
