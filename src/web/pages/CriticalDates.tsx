import { useState } from "react";
import { EVENT_LC_ONLY, URGENCY_LEVELS } from "../../shared/constants";
import type { CriticalDateView } from "../../shared/types";
import { useApi } from "../api";
import { AddCriticalDateButton, CriticalDatesTable } from "../components/tables";
import { ErrorBox, fmtDate, Loading, matches, PageHead } from "../components/ui";
import { useSession } from "../session";

export function CriticalDatesPage() {
  const { data, error, reload } = useApi<{ as_of: string; critical_dates: CriticalDateView[] }>("/critical-dates");
  const { can } = useSession();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [urgency, setUrgency] = useState("");
  const [showResolved, setShowResolved] = useState(false);
  const [showRetired, setShowRetired] = useState(false);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rows = data.critical_dates.filter(
    (r) =>
      matches(q, r.store_id, r.location_name, r.landlord, r.source, r.action_note) &&
      (!type || r.event_type === type) &&
      (!urgency || r.urgency === urgency) &&
      (showResolved || r.status !== "Resolved") &&
      (showRetired || r.event_type !== EVENT_LC_ONLY),
  );
  return (
    <>
      <PageHead
        title="Critical Dates"
        sub={`Lease expirations and renewal notice deadlines. Days counted from ${fmtDate(data.as_of)} (Eastern).`}
        actions={can.edit && <AddCriticalDateButton onDone={reload} />}
      />
      <div className="toolbar">
        <input type="search" placeholder="Search store, landlord, source…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Event type">
          <option value="">All event types</option>
          <option>Lease Expiration</option>
          <option>Renewal Notice Deadline</option>
          {showRetired && <option>{EVENT_LC_ONLY}</option>}
        </select>
        <select value={urgency} onChange={(e) => setUrgency(e.target.value)} aria-label="Urgency">
          <option value="">All urgency</option>
          {URGENCY_LEVELS.filter((u) => u !== "Gap").map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
        <label className="checkbox">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired LeaseCake-only rows
        </label>
        <span className="muted small right">
          {rows.length} of {data.critical_dates.length}
        </span>
      </div>
      <CriticalDatesTable rows={rows} showStore onChange={reload} />
    </>
  );
}
