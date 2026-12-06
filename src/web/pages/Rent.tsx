import { useState } from "react";
import type { RentRow } from "../../shared/types";
import { useApi } from "../api";
import { AddRentButton, RentTable } from "../components/tables";
import { ErrorBox, Loading, matches, PageHead } from "../components/ui";
import { useSession } from "../session";

export function RentPage() {
  const { data, error, reload } = useApi<{ rent_schedule: RentRow[] }>("/rent");
  const { can } = useSession();
  const [q, setQ] = useState("");
  const [verified, setVerified] = useState("");
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rows = data.rent_schedule.filter((r) => matches(q, r.store_id, r.location_name, r.period_label, r.source_document) && (!verified || (verified === "Yes" ? r.verified === "Yes" : r.verified !== "Yes")));
  return (
    <>
      <PageHead title="Rent Schedule" sub="Rent steps by period, each tied to its source document and page." actions={can.edit && <AddRentButton onDone={reload} />} />
      <div className="toolbar">
        <input type="search" placeholder="Search store, period, source…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={verified} onChange={(e) => setVerified(e.target.value)} aria-label="Verified">
          <option value="">Verified or not</option>
          <option value="Yes">Verified</option>
          <option value="No">Not verified</option>
        </select>
        <span className="muted small right">
          {rows.length} of {data.rent_schedule.length}
        </span>
      </div>
      <RentTable rows={rows} showStore onChange={reload} />
    </>
  );
}
