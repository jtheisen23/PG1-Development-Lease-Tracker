import { useState } from "react";
import type { CleanupView } from "../../shared/types";
import { useApi } from "../api";
import { AddCleanupButton, CleanupTable } from "../components/tables";
import { ErrorBox, Loading, matches, PageHead } from "../components/ui";
import { useSession } from "../session";

export function CleanupPage() {
  const { data, error, reload } = useApi<{ cleanup: CleanupView[] }>("/cleanup");
  const { can, meta } = useSession();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("open");
  const [priority, setPriority] = useState("");
  const [issue, setIssue] = useState("");
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rows = data.cleanup.filter(
    (r) =>
      matches(q, r.store_id, r.issue_type, r.detail, r.file_title, r.suggested_action) &&
      (status === "all" || (status === "open" ? r.status !== "Done" : r.status === status)) &&
      (!priority || r.effective_priority === priority) &&
      (!issue || r.issue_type === issue),
  );
  const urgent = data.cleanup.filter((r) => r.status !== "Done" && r.effective_priority === "URGENT").length;
  return (
    <>
      <PageHead
        title="Mason Cleanup"
        sub={`File and data problems to fix. ${urgent} URGENT: items become URGENT automatically when the store's notice deadline or expiration is within 180 days or has passed.`}
        actions={can.edit && <AddCleanupButton onDone={reload} />}
      />
      <div className="toolbar">
        <input type="search" placeholder="Search store, issue, detail…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="open">Open + In progress</option>
          <option value="Open">Open</option>
          <option value="In progress">In progress</option>
          <option value="Done">Done</option>
          <option value="all">All</option>
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Priority">
          <option value="">All priorities</option>
          {(meta?.priorities ?? []).map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select value={issue} onChange={(e) => setIssue(e.target.value)} aria-label="Issue type">
          <option value="">All issue types</option>
          {(meta?.issue_types ?? []).map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <span className="muted small right">
          {rows.length} of {data.cleanup.length}
        </span>
      </div>
      <CleanupTable rows={rows} showStore onChange={reload} />
    </>
  );
}
