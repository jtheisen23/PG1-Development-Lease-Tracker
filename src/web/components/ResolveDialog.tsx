import { useState } from "react";
import { api } from "../api";
import { fmtDate, Modal, useToast } from "./ui";

interface Props {
  date: { event_id: string; store_id: string; event_type: string; event_date: string | null };
  onClose: () => void;
  onDone: () => void;
}

/** Mark a Critical Dates row handled (notice sent, renewal signed, store closed...). It drops off Alerts. */
export function ResolveDialog({ date, onClose, onDone }: Props) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/critical-dates/${encodeURIComponent(date.event_id)}`, { status: "Resolved", resolution_note: note });
      toast.ok(`${date.store_id} ${date.event_type} marked resolved.`);
      onDone();
      onClose();
    } catch (e) {
      toast.err(e as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Resolve: ${date.store_id} ${date.event_type}`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={busy || !note.trim()}>
            Mark resolved
          </button>
        </>
      }
    >
      <p>
        {date.event_type} on <b>{fmtDate(date.event_date)}</b>. Resolved dates leave the Alerts list but stay on Critical Dates with your note.
      </p>
      <label className="field">
        <span>What was done?</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Renewal notice sent by FedEx 3/2, tracking 1234; landlord acknowledged 3/9" autoFocus />
      </label>
    </Modal>
  );
}
