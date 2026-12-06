import { useState } from "react";
import { Link } from "react-router-dom";
import type { CleanupView, CriticalDateView } from "../../shared/types";
import { useApi } from "../api";
import { ResolveDialog } from "../components/ResolveDialog";
import { ErrorBox, fmtDate, fmtDays, Loading, PageHead, PriorityChip, ReviewChip } from "../components/ui";
import { useSession } from "../session";

type Alert = CriticalDateView & { bucket: "Passed" | "Critical" | "Watch" };
interface AlertsResponse {
  as_of: string;
  timezone: string;
  alerts: Alert[];
  gaps: { store_id: string; location_name: string | null; expiration_basis: string | null; review_status: string | null }[];
  urgency_counts: Record<string, number>;
  pending_review: number;
  store_count: number;
  cleanup_open: number;
  cleanup_urgent: CleanupView[];
}

function longDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function AlertsPage() {
  const { data, error, reload } = useApi<AlertsResponse>("/reports/alerts");
  const { can } = useSession();
  const [bucket, setBucket] = useState<"all" | Alert["bucket"]>("all");
  const [resolving, setResolving] = useState<Alert | null>(null);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const count = (b: Alert["bucket"]) => data.alerts.filter((a) => a.bucket === b).length;
  const shown = data.alerts.filter((a) => bucket === "all" || a.bucket === bucket);

  return (
    <>
      <PageHead
        title="Alerts"
        sub={`As of ${longDate(data.as_of)} (Eastern). Verified lease expirations and renewal notice deadlines in the next 180 days, including passed ones not yet resolved.`}
      />
      <div className="cards">
        <button className="card tone-passed" style={{ textAlign: "left", display: "block" }} onClick={() => setBucket("Passed")}>
          <div className="label">Passed, unresolved</div>
          <div className="value">{count("Passed")}</div>
          <div className="hint">Date has gone by</div>
        </button>
        <button className="card tone-critical" style={{ textAlign: "left", display: "block" }} onClick={() => setBucket("Critical")}>
          <div className="label">Critical</div>
          <div className="value">{count("Critical")}</div>
          <div className="hint">Within 60 days</div>
        </button>
        <button className="card tone-watch" style={{ textAlign: "left", display: "block" }} onClick={() => setBucket("Watch")}>
          <div className="label">Watch</div>
          <div className="value">{count("Watch")}</div>
          <div className="hint">61 to 180 days</div>
        </button>
        <Link className="card tone-gap" to="/locations?urgency=Gap" style={{ color: "inherit", textDecoration: "none" }}>
          <div className="label">Gap stores</div>
          <div className="value">{data.gaps.length}</div>
          <div className="hint">No expiration on file</div>
        </Link>
        <Link className="card tone-neutral" to="/locations?review=pending" style={{ color: "inherit", textDecoration: "none" }}>
          <div className="label">Pending review</div>
          <div className="value">{data.pending_review}</div>
          <div className="hint">of {data.store_count} stores not Verified</div>
        </Link>
        <Link className="card tone-neutral" to="/cleanup" style={{ color: "inherit", textDecoration: "none" }}>
          <div className="label">Open cleanup</div>
          <div className="value">{data.cleanup_open}</div>
          <div className="hint">{data.cleanup_urgent.length} URGENT</div>
        </Link>
      </div>

      <div className="toolbar">
        <div className="seg" role="group" aria-label="Filter alerts">
          {(["all", "Passed", "Critical", "Watch"] as const).map((b) => (
            <button key={b} className={bucket === b ? "on" : ""} onClick={() => setBucket(b)}>
              {b === "all" ? `All (${data.alerts.length})` : `${b} (${count(b)})`}
            </button>
          ))}
        </div>
      </div>
      <div className="table-wrap">
        <table className="grid">
          <thead>
            <tr>
              <th>Status</th>
              <th className="num">When</th>
              <th>Store</th>
              <th>Event</th>
              <th>Landlord</th>
              <th>Source</th>
              <th>Action note</th>
              {can.edit && <th />}
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <tr key={a.event_id}>
                <td>
                  <span className={`chip u-${a.bucket}`}>{a.bucket}</span>
                </td>
                <td className="num">
                  {fmtDays(a.days_until)}
                  <div className="small muted">{fmtDate(a.event_date)}</div>
                </td>
                <td style={{ minWidth: 140 }}>
                  <Link to={`/stores/${encodeURIComponent(a.store_id)}`}>
                    <b>{a.store_id}</b>
                  </Link>{" "}
                  {a.location_name}
                </td>
                <td style={{ minWidth: 110 }}>{a.event_type}</td>
                <td className="clip-sm" title={a.landlord ?? ""}>
                  {a.landlord}
                  {a.notice_period && <div className="small muted">Notice: {a.notice_period}</div>}
                </td>
                <td className="clip-sm small" title={a.source ?? ""}>
                  {a.source}
                </td>
                <td className="wrap">{a.action_note}</td>
                {can.edit && (
                  <td>
                    <button className="small" onClick={() => setResolving(a)}>
                      Resolve…
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <div className="empty">Nothing in this window. Only dates from a verified source document appear here.</div>}
      </div>

      <div className="spacer" />
      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h3>Gap: no expiration on file ({data.gaps.length})</h3>
            <span className="muted small right">Needs a commencement letter or amendment</span>
          </div>
          <table className="grid">
            <tbody>
              {data.gaps.map((g) => (
                <tr key={g.store_id}>
                  <td className="nowrap">
                    <Link to={`/stores/${encodeURIComponent(g.store_id)}`}>
                      <b>{g.store_id}</b>
                    </Link>{" "}
                    {g.location_name}
                  </td>
                  <td className="small muted">{g.expiration_basis}</td>
                  <td>
                    <ReviewChip value={g.review_status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.gaps.length && <div className="empty">Every store has an expiration date.</div>}
        </div>
        <div className="panel">
          <div className="panel-head">
            <h3>URGENT cleanup ({data.cleanup_urgent.length})</h3>
            <Link className="right small" to="/cleanup">
              All cleanup →
            </Link>
          </div>
          <table className="grid">
            <tbody>
              {data.cleanup_urgent.map((r) => (
                <tr key={r.id}>
                  <td>
                    <PriorityChip value={r.effective_priority} base={r.priority} />
                  </td>
                  <td className="nowrap">
                    {r.store_id && (
                      <Link to={`/stores/${encodeURIComponent(r.store_id)}`}>
                        <b>{r.store_id}</b>
                      </Link>
                    )}
                  </td>
                  <td>
                    <div>{r.issue_type}</div>
                    {r.detail && <div className="small muted">{r.detail}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.cleanup_urgent.length && <div className="empty">No URGENT cleanup items.</div>}
        </div>
      </div>
      {resolving && <ResolveDialog date={resolving} onClose={() => setResolving(null)} onDone={reload} />}
    </>
  );
}
