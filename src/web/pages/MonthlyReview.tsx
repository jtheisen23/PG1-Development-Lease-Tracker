import { Link } from "react-router-dom";
import type { CleanupView, CriticalDateView } from "../../shared/types";
import { useApi } from "../api";
import { copyText, ErrorBox, fmtDate, fmtDays, fmtStamp, Loading, PageHead, PriorityChip, useToast } from "../components/ui";

type Alert = CriticalDateView & { bucket: string };
interface Review {
  as_of: string;
  passed: Alert[];
  critical: Alert[];
  watch: Alert[];
  gaps: {
    store_id: string;
    location_name: string | null;
    missing: string[];
    expiration_basis: string | null;
    last_extraction: string | null;
    new_files: { id: number; file_title: string; uploaded_at: string | null; extraction_status: string }[];
  }[];
  cleanup: CleanupView[];
  checks: string[];
  markdown: string;
}

const Store = ({ id, name }: { id: string; name?: string | null }) => (
  <>
    <Link to={`/stores/${encodeURIComponent(id)}`}>
      <b>{id}</b>
    </Link>{" "}
    {name}
  </>
);

function AlertSection({ title, hint, rows }: { title: string; hint: string; rows: Alert[] }) {
  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <div className="panel-head">
        <h3>
          {title} ({rows.length})
        </h3>
        <span className="muted small">{hint}</span>
      </div>
      {rows.length ? (
        <table className="grid">
          <tbody>
            {rows.map((a) => (
              <tr key={a.event_id}>
                <td className="nowrap" style={{ width: 220 }}>
                  <Store id={a.store_id} name={a.location_name} />
                </td>
                <td className="nowrap">{a.event_type}</td>
                <td className="nowrap">{fmtDate(a.event_date)}</td>
                <td className="nowrap num">{fmtDays(a.days_until)}</td>
                <td className="wrap small">{a.action_note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="empty">None.</div>
      )}
    </div>
  );
}

export function MonthlyReviewPage() {
  const { data, error, reload } = useApi<Review>("/reports/monthly-review");
  const toast = useToast();
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const download = () => {
    const blob = new Blob([data.markdown], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `PG1 lease review ${data.as_of}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const withFiles = data.gaps.filter((g) => g.new_files.length);
  return (
    <>
      <PageHead
        title="Monthly review"
        sub={`Briefing as of ${fmtDate(data.as_of)} (Eastern): what passed, what is coming up, stores still missing dates, open cleanup, and data checks.`}
        actions={
          <>
            <button onClick={() => copyText(data.markdown).then(() => toast.ok("Briefing copied."), () => toast.err("Could not copy."))}>Copy briefing</button>
            <button onClick={download}>Download .md</button>
            <button onClick={reload}>Refresh</button>
          </>
        }
      />
      <AlertSection title="Passed and unresolved" hint="Date has gone by and nobody marked it resolved" rows={data.passed} />
      <AlertSection title="Critical" hint="Within 60 days" rows={data.critical} />
      <AlertSection title="Watch" hint="61 to 180 days" rows={data.watch} />

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-head">
          <h3>Stores missing an expiration or notice deadline ({data.gaps.length})</h3>
          {withFiles.length > 0 && <span className="chip info">{withFiles.length} have new files to extract</span>}
        </div>
        {data.gaps.length ? (
          <table className="grid">
            <tbody>
              {data.gaps.map((g) => (
                <tr key={g.store_id}>
                  <td className="nowrap" style={{ width: 220 }}>
                    <Store id={g.store_id} name={g.location_name} />
                  </td>
                  <td className="nowrap">missing {g.missing.join(" and ")}</td>
                  <td className="small muted">{g.last_extraction ? `last extracted ${fmtStamp(g.last_extraction)}` : "never extracted"}</td>
                  <td className="wrap small">
                    {g.new_files.length > 0 && (
                      <>
                        <b>New files:</b> {g.new_files.map((f) => f.file_title).join(", ")}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">Every store has both dates.</div>
        )}
      </div>

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-head">
          <h3>Open URGENT and High cleanup ({data.cleanup.length})</h3>
        </div>
        {data.cleanup.length ? (
          <table className="grid">
            <tbody>
              {data.cleanup.map((r) => (
                <tr key={r.id}>
                  <td style={{ width: 90 }}>
                    <PriorityChip value={r.effective_priority} base={r.priority} />
                  </td>
                  <td className="nowrap" style={{ width: 120 }}>
                    {r.store_id && <Store id={r.store_id} />}
                  </td>
                  <td className="nowrap">{r.issue_type}</td>
                  <td className="wrap small">{r.detail}</td>
                  <td className="small">{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">None open.</div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>Data checks ({data.checks.length})</h3>
          <span className="muted small">Things that do not add up between tabs</span>
        </div>
        <div className="panel-body">
          {data.checks.length ? (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {data.checks.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          ) : (
            <div className="muted">No problems found.</div>
          )}
        </div>
      </div>
    </>
  );
}
