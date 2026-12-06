import { useState } from "react";
import type { DocumentRow } from "../../shared/types";
import { useApi } from "../api";
import { DocumentsTable } from "../components/DocumentsPanel";
import { ErrorBox, Loading, matches, PageHead } from "../components/ui";
import { useSession } from "../session";

export function DocumentsPage() {
  const { data, error, reload } = useApi<{ documents: DocumentRow[] }>("/documents");
  const { meta } = useSession();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [extraction, setExtraction] = useState("");
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rows = data.documents.filter(
    (d) =>
      matches(q, d.store_id, d.file_title, d.doc_type, d.notes, d.original_filename) &&
      (!category || (category === "draft" ? !!d.is_draft : d.category === category)) &&
      (!extraction || (extraction === "link" ? !d.r2_key : d.r2_key && d.extraction_status === extraction)),
  );
  return (
    <>
      <PageHead title="Documents" sub="Every lease file on record. Upload new files from a store's page so they are filed under the right store." />
      <div className="toolbar">
        <input type="search" placeholder="Search store, file name, type…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {(meta?.doc_categories ?? []).map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={extraction} onChange={(e) => setExtraction(e.target.value)} aria-label="Extraction status">
          <option value="">Any extraction status</option>
          <option value="none">Not extracted</option>
          <option value="done">Extracted</option>
          <option value="error">Error</option>
          <option value="link">Link only (no file)</option>
        </select>
        <span className="muted small right">
          {rows.length} of {data.documents.length}
        </span>
      </div>
      <DocumentsTable docs={rows} showStore onChange={reload} />
    </>
  );
}
