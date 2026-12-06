import { useState } from "react";
import { api } from "../api";
import { ErrorBox, PageHead, useToast } from "../components/ui";
import { useSession } from "../session";
import { downloadBlob, exportWorkbook, readWorkbook, type SheetIn } from "../xlsx";

interface Preview {
  counts: Record<string, number>;
  generic: { tab: string; rows: number; columns: string[] }[];
  sheets: string[];
  warnings: string[];
  redactions: number;
  skipped_stores: string[];
  sample_locations: Record<string, unknown>[];
}

const LABELS: Record<string, string> = {
  locations: "Locations",
  lease_terms: "Lease Terms",
  critical_dates: "Critical Dates",
  rent_schedule: "Rent Schedule",
  documents: "Documents (links)",
  cleanup: "Mason Cleanup",
};

export function ImportExportPage() {
  const { can } = useSession();
  const toast = useToast();
  const [exporting, setExporting] = useState(false);

  const doExport = async () => {
    setExporting(true);
    try {
      const data = await api.get<Parameters<typeof exportWorkbook>[0]>("/export");
      const blob = await exportWorkbook(data);
      downloadBlob(blob, `PG1 Lease Tracker ${data.as_of}.xlsx`);
    } catch (e) {
      toast.err(e as Error);
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHead title={can.admin ? "Import & export" : "Export"} />
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <h3>Export to Excel</h3>
        </div>
        <div className="panel-body">
          <p>Downloads every tab as one .xlsx file, in the same layout as the tracker sheet, with today's calculated days and urgency filled in. Links to uploaded files open in this app (sign-in required).</p>
          <button className="primary" disabled={exporting} onClick={doExport}>
            {exporting ? "Building file…" : "Download .xlsx"}
          </button>
        </div>
      </div>
      {can.admin && <ImportPanel />}
    </>
  );
}

function ImportPanel() {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<Record<string, SheetIn> | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mode, setMode] = useState<"replace" | "merge">("replace");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ counts: Record<string, number>; skipped_stores: string[]; redactions: number } | null>(null);

  const choose = async (f: File | null) => {
    setFile(f);
    setPreview(null);
    setResult(null);
    setError(null);
    if (!f) return;
    setBusy("Reading the workbook…");
    try {
      const s = await readWorkbook(f);
      setSheets(s);
      setBusy("Checking columns…");
      setPreview(await api.post<Preview>("/import/preview", { sheets: s }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const run = async () => {
    if (!sheets) return;
    if (mode === "replace" && !confirm("Replace mode clears Locations, Lease Terms, Critical Dates, Rent Schedule, Mason Cleanup and link-only Documents before importing. Uploaded files are kept. Continue?")) return;
    setBusy("Importing…");
    setError(null);
    try {
      const res = await api.post<{ counts: Record<string, number>; skipped_stores: string[]; redactions: number }>("/import", { sheets, mode });
      setResult(res);
      setPreview(null);
      toast.ok("Import finished.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Import the Google Sheet</h3>
      </div>
      <div className="panel-body stack">
        <div>
          In Google Sheets open the tracker, then <b>File → Download → Microsoft Excel (.xlsx)</b>, and choose that file here. Tabs are matched by name (Locations,
          Lease Terms, Critical Dates, Rent Schedule, Documents, Mason Cleanup); Pipeline, Acquisitions, Sources and any other tab are brought over as they are. The
          Alerts tab is skipped because the app rebuilds it. Calculated columns are recalculated, not copied.
        </div>
        <div className="banner info" style={{ margin: 0 }}>
          Do not import a LeaseCake export: LeaseCake is not a source for this tracker. Its old cross-check columns (AC–AF) come across for reference only. Personal ID numbers
          (SSNs, driver's license numbers) are removed automatically if any are found.
        </div>
        <div className="row">
          <input type="file" accept=".xlsx" onChange={(e) => void choose(e.target.files?.[0] ?? null)} />
          {busy && <span className="muted">{busy}</span>}
        </div>
        {error && <ErrorBox error={error} />}
        {preview && (
          <>
            <h3>What will be imported from {file?.name}</h3>
            <table className="grid" style={{ maxWidth: 560 }}>
              <tbody>
                {Object.entries(preview.counts).map(([k, n]) => (
                  <tr key={k}>
                    <td>{LABELS[k] ?? k}</td>
                    <td className="num">{n} rows</td>
                  </tr>
                ))}
                {preview.generic.map((g) => (
                  <tr key={g.tab}>
                    <td>
                      {g.tab} <span className="muted small">(as is: {g.columns.length} columns)</span>
                    </td>
                    <td className="num">{g.rows} rows</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.skipped_stores.length > 0 && (
              <div className="banner warn" style={{ margin: 0 }}>
                Skipped on Locations (excluded, terminated or pipeline-only): {preview.skipped_stores.join(", ")}
              </div>
            )}
            {preview.redactions > 0 && (
              <div className="banner warn" style={{ margin: 0 }}>
                {preview.redactions} personal ID number(s) found and will be replaced with [REDACTED].
              </div>
            )}
            {preview.warnings.length > 0 && (
              <details>
                <summary>{preview.warnings.length} warning(s)</summary>
                <ul className="small">
                  {preview.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="row">
              <div className="seg">
                <button className={mode === "replace" ? "on" : ""} onClick={() => setMode("replace")}>
                  Replace everything
                </button>
                <button className={mode === "merge" ? "on" : ""} onClick={() => setMode("merge")}>
                  Merge (update matching stores)
                </button>
              </div>
              <button className="primary" disabled={!!busy || !preview.counts.locations} onClick={run}>
                Import
              </button>
            </div>
            <div className="muted small">
              {mode === "replace"
                ? "Use for the first import: the app's tracker tabs are cleared and rebuilt from the file. Uploaded documents and extraction history are kept."
                : "Locations rows are updated by store #, lease terms by store + field; other rows are added. Nothing is deleted."}
            </div>
          </>
        )}
        {result && (
          <div className="banner ok" style={{ margin: 0 }}>
            <div>
              <b>Imported.</b>{" "}
              {Object.entries(result.counts)
                .map(([k, n]) => `${LABELS[k] ?? k}: ${n}`)
                .join(" · ")}
              {result.skipped_stores.length > 0 && <div>Skipped: {result.skipped_stores.join(", ")}</div>}
              {result.redactions > 0 && <div>{result.redactions} personal ID number(s) redacted.</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
