import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { DocumentRow, ExtractionRunRow } from "../../shared/types";
import { api } from "../api";
import { useSession } from "../session";
import { FormDialog } from "./FormDialog";
import { fmtBytes, fmtDate, fmtStamp, StatusChip, useSort, useToast } from "./ui";

const EXTRACTABLE = /\.(pdf|docx)$/i;

export function canExtract(d: Pick<DocumentRow, "r2_key" | "file_title" | "original_filename" | "content_type">) {
  return !!d.r2_key && (EXTRACTABLE.test(d.original_filename ?? d.file_title) || d.content_type === "application/pdf");
}

interface UploadProps {
  storeId: string;
  canRunExtraction: boolean;
  onUploaded: (run: ExtractionRunRow | null) => void;
}

export function UploadBox({ storeId, canRunExtraction, onUploaded }: UploadProps) {
  const { meta } = useSession();
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [docType, setDocType] = useState("");
  const [docDate, setDocDate] = useState("");
  const [isDraft, setIsDraft] = useState(false);
  const [notes, setNotes] = useState("");
  const [extract, setExtract] = useState(canRunExtraction);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const add = (list: FileList | null) => list && setFiles((cur) => [...cur, ...Array.from(list)]);
  const upload = async () => {
    const form = new FormData();
    form.set("store_id", storeId);
    if (docType) form.set("doc_type", docType);
    if (docDate) form.set("doc_date", docDate);
    if (isDraft) form.set("is_draft", "1");
    if (notes) form.set("notes", notes);
    if (extract) form.set("extract", "1");
    files.forEach((f) => form.append("files", f));
    setBusy(true);
    try {
      const res = await api.upload<{ document_ids: number[]; run: ExtractionRunRow | null; run_error: string | null; duplicates: string[] }>("/documents", form);
      toast.ok(`Uploaded ${res.document_ids.length} file${res.document_ids.length === 1 ? "" : "s"}.`);
      if (res.duplicates?.length) toast.err(`Possible duplicate: ${res.duplicates.join("; ")}. Delete the extra copy if it is the same file.`);
      if (res.run_error) toast.err(`Extraction not started: ${res.run_error}`);
      setFiles([]);
      setNotes("");
      setDocType("");
      setDocDate("");
      setIsDraft(false);
      onUploaded(res.run);
    } catch (e) {
      toast.err(e as Error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <div className="panel-head">
        <h3>Add documents</h3>
        <span className="muted small">Signed PDFs preferred. Word files are read but flagged until a signed PDF is filed.</span>
      </div>
      <div className="panel-body">
        <div
          className={`dropzone${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            add(e.dataTransfer.files);
          }}
        >
          Drop lease files here or{" "}
          <button className="link" onClick={() => input.current?.click()}>
            choose files
          </button>
          <input ref={input} type="file" multiple hidden accept=".pdf,.docx,.doc,.xlsx,.jpg,.jpeg,.png,.tif,.tiff" onChange={(e) => (add(e.target.files), (e.target.value = ""))} />
          {files.length > 0 && (
            <ul style={{ textAlign: "left", margin: "10px auto 0", maxWidth: 560 }}>
              {files.map((f, i) => (
                <li key={i} className="small">
                  {f.name} <span className="muted">({fmtBytes(f.size)})</span>{" "}
                  <button className="link small" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {files.length > 0 && (
          <>
            <div className="form-grid" style={{ marginTop: 12 }}>
              <label className="field">
                <span>Document type{files.length > 1 ? " (one file only)" : ""}</span>
                <select value={docType} onChange={(e) => setDocType(e.target.value)} disabled={files.length > 1}>
                  <option value="">Let extraction decide</option>
                  {meta?.doc_types.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Signing date{files.length > 1 ? " (one file only)" : ""}</span>
                <input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} disabled={files.length > 1} />
              </label>
              <label className="field">
                <span>Notes</span>
                <input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <label className="checkbox">
                <input type="checkbox" checked={isDraft} onChange={(e) => setIsDraft(e.target.checked)} /> Draft (unsigned)
              </label>
              {canRunExtraction && (
                <label className="checkbox">
                  <input type="checkbox" checked={extract} onChange={(e) => setExtract(e.target.checked)} /> Extract lease data after upload
                </label>
              )}
              <button className="primary right" disabled={busy} onClick={upload}>
                {busy ? "Uploading…" : `Upload ${files.length} file${files.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface TableProps {
  docs: DocumentRow[];
  showStore?: boolean;
  selectable?: boolean;
  selected?: Set<number>;
  onSelect?: (s: Set<number>) => void;
  onChange: () => void;
}

export function DocumentsTable({ docs, showStore, selectable, selected, onSelect, onChange }: TableProps) {
  const { can, meta } = useSession();
  const [editing, setEditing] = useState<DocumentRow | null>(null);
  const toast = useToast();
  const { sorted, th } = useSort(docs, { key: "doc_date", dir: "desc" });
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelect?.(next);
  };
  const href = (d: DocumentRow) => (d.r2_key ? `/api/documents/${d.id}/file` : d.link);
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            {selectable && <th />}
            {showStore && th("store_id", "store_id")}
            {th("category", "category")}
            {th("file_title", "file_title")}
            {th("doc_type", "type")}
            {th("doc_date", "signed")}
            {th("execution", "execution")}
            {th("extraction_status", "extraction")}
            <th>notes</th>
            {th("uploaded_at", "added")}
            {can.edit && <th />}
          </tr>
        </thead>
        <tbody>
          {sorted.map((d) => (
            <tr key={d.id}>
              {selectable && (
                <td>
                  <input type="checkbox" disabled={!canExtract(d)} checked={selected?.has(d.id) ?? false} onChange={() => toggle(d.id)} aria-label={`Select ${d.file_title}`} />
                </td>
              )}
              {showStore && (
                <td className="nowrap">
                  <Link to={`/stores/${encodeURIComponent(d.store_id)}`}>
                    <b>{d.store_id}</b>
                  </Link>
                </td>
              )}
              <td>{d.is_draft ? <span className="chip pending">draft</span> : d.category ? <span className="chip neutral">{d.category}</span> : null}</td>
              <td className="wrap">
                {href(d) ? (
                  <a href={href(d)!} target="_blank" rel="noreferrer noopener">
                    {d.file_title}
                  </a>
                ) : (
                  d.file_title
                )}
                <div className="small muted">
                  {d.type}
                  {d.size_bytes ? ` · ${fmtBytes(d.size_bytes)}` : ""}
                  {d.original_filename && d.original_filename !== d.file_title ? ` · uploaded as ${d.original_filename}` : ""}
                </div>
              </td>
              <td className="nowrap">{d.doc_type}</td>
              <td className="nowrap">{fmtDate(d.doc_date)}</td>
              <td className="small">{d.execution}</td>
              <td>
                {d.r2_key ? (
                  <>
                    <StatusChip value={d.extraction_status} />
                    {d.extraction_error && <div className="small danger-text">{d.extraction_error}</div>}
                    {d.extracted_at && <div className="small muted">{fmtStamp(d.extracted_at)}</div>}
                  </>
                ) : (
                  <span className="small muted">link only</span>
                )}
              </td>
              <td className="wrap small">{d.notes}</td>
              <td className="small muted nowrap">
                {fmtStamp(d.uploaded_at ?? d.created_at)}
                <div>{d.uploaded_by}</div>
              </td>
              {can.edit && (
                <td className="nowrap">
                  <button className="small" onClick={() => setEditing(d)}>
                    Edit
                  </button>{" "}
                  {can.admin && (
                    <button
                      className="small danger"
                      onClick={async () => {
                        if (!confirm(`Delete ${d.file_title}? The file is removed permanently.`)) return;
                        try {
                          await api.del(`/documents/${d.id}`);
                          onChange();
                        } catch (e) {
                          toast.err(e as Error);
                        }
                      }}
                    >
                      Delete
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!docs.length && <div className="empty">No documents yet.</div>}
      {editing && (
        <FormDialog
          title={`Edit ${editing.file_title}`}
          intro={<span className="muted">Use the standard name: &lt;store #&gt; - &lt;Doc type&gt; - &lt;YYYY-MM-DD&gt;.pdf. Change the store # to move a file filed under the wrong store.</span>}
          fields={[
            { key: "file_title", label: "File name", required: true, full: true },
            { key: "store_id", label: "Store #", required: true },
            { key: "doc_type", label: "Document type", kind: "select", options: meta?.doc_types ?? [] },
            { key: "doc_date", label: "Signing date", kind: "date" },
            { key: "category", label: "Category", kind: "select", options: meta?.doc_categories ?? [] },
            { key: "execution", label: "Execution" },
            { key: "link", label: "Link", full: true },
            { key: "notes", label: "Notes", kind: "textarea" },
          ]}
          initial={Object.fromEntries(
            ["file_title", "store_id", "doc_type", "doc_date", "category", "execution", "link", "notes"].map((k) => [k, String((editing as unknown as Record<string, unknown>)[k] ?? "")]),
          )}
          onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            await api.patch(`/documents/${editing.id}`, v);
            onChange();
          }}
        />
      )}
    </div>
  );
}
