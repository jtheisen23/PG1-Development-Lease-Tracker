import { useState } from "react";
import { REVIEW_VERIFIED } from "../../shared/constants";
import type { LeaseTermRow } from "../../shared/types";
import { useApi } from "../api";
import { AddLeaseTermButton, LeaseTermsTable } from "../components/tables";
import { ErrorBox, Loading, matches, PageHead } from "../components/ui";
import { useSession } from "../session";

export function LeaseTermsPage() {
  const { data, error, reload } = useApi<{ lease_terms: LeaseTermRow[] }>("/lease-terms");
  const { can } = useSession();
  const [q, setQ] = useState("");
  const [review, setReview] = useState("");
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rows = data.lease_terms.filter(
    (r) =>
      matches(q, r.store_id, r.field, r.value, r.quote, r.source_file) &&
      (!review || (review === "verified" ? r.reviewed === REVIEW_VERIFIED : r.reviewed !== REVIEW_VERIFIED)),
  );
  return (
    <>
      <PageHead title="Lease Terms" sub="One row per finding, with the page and quote it came from." actions={can.edit && <AddLeaseTermButton onDone={reload} />} />
      <div className="toolbar">
        <input type="search" placeholder="Search store, field, value, quote…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={review} onChange={(e) => setReview(e.target.value)} aria-label="Review status">
          <option value="">Any review status</option>
          <option value="pending">Pending review</option>
          <option value="verified">Verified</option>
        </select>
        <span className="muted small right">
          {rows.length} of {data.lease_terms.length}
        </span>
      </div>
      <LeaseTermsTable rows={rows} showStore onChange={reload} />
    </>
  );
}
