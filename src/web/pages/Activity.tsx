import { useState } from "react";
import type { AuditRow } from "../../shared/types";
import { qs, useApi } from "../api";
import { ErrorBox, Loading, PageHead } from "../components/ui";
import { HistoryTable } from "./Store";

export function ActivityPage() {
  const [store, setStore] = useState("");
  const [limit, setLimit] = useState(300);
  const { data, error, reload } = useApi<{ audit: AuditRow[] }>(`/reports/audit${qs({ store_id: store.trim() || undefined, limit })}`);
  return (
    <>
      <PageHead title="Activity log" sub="Every change, by person, AI extraction or import." />
      <div className="toolbar">
        <input type="search" placeholder="Filter by store #" value={store} onChange={(e) => setStore(e.target.value)} />
        <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} aria-label="How many">
          <option value={300}>Last 300</option>
          <option value={1000}>Last 1,000</option>
        </select>
      </div>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : <HistoryTable rows={data.audit} showStore />}
    </>
  );
}
