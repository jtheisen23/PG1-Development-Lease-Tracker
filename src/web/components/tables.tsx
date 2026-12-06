// Record tables shared by the store page and the tab-wide pages.

import { useState } from "react";
import { Link } from "react-router-dom";
import { EVENT_LC_ONLY, EVENT_TYPES } from "../../shared/constants";
import type { CleanupView, CriticalDateView, LeaseTermRow, RentRow } from "../../shared/types";
import { api } from "../api";
import { useSession } from "../session";
import { EditableCell } from "./EditableCell";
import { FormDialog } from "./FormDialog";
import { ResolveDialog } from "./ResolveDialog";
import { fmtDate, fmtDays, fmtMoney, fmtStamp, PriorityChip, ReviewChip, UrgencyChip, useSort, useToast } from "./ui";

const StoreCell = ({ id }: { id: string | null }) =>
  id ? (
    <td className="nowrap">
      <Link to={`/stores/${encodeURIComponent(id)}`}>
        <b>{id}</b>
      </Link>
    </td>
  ) : (
    <td className="muted">—</td>
  );

function useAction(onChange: () => void) {
  const toast = useToast();
  return async (fn: () => Promise<unknown>, okText?: string) => {
    try {
      await fn();
      if (okText) toast.ok(okText);
      onChange();
    } catch (e) {
      toast.err(e as Error);
    }
  };
}

/** Pages like "p. 4" or "Exhibit C p. 2" become a link straight to that PDF page. */
export function SourceLink({ link, label, page }: { link: string | null; label: string | null; page?: string | null }) {
  if (!link && !label) return null;
  const pageNum = page ? /\d+/.exec(page)?.[0] : null;
  const href = link && pageNum && link.startsWith("/api/documents/") && !link.includes("#") ? `${link}#page=${pageNum}` : link;
  return href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" title={label ?? undefined}>
      {label || "Source"}
    </a>
  ) : (
    <span>{label}</span>
  );
}

// ---------------------------------------------------------------- Lease Terms
export function LeaseTermsTable({ rows, showStore, onChange }: { rows: LeaseTermRow[]; showStore?: boolean; onChange: () => void }) {
  const { can } = useSession();
  const act = useAction(onChange);
  const { sorted, th } = useSort(rows, { key: showStore ? "store_id" : "field" });
  const patch = (id: number, k: string) => (v: string | null) => api.patch(`/lease-terms/${id}`, { [k]: v }).then(onChange);
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            {showStore && th("store_id", "store_id")}
            {th("field", "field")}
            {th("value", "value")}
            {th("page", "page")}
            <th>quote</th>
            {th("source_file", "source_file")}
            {th("extracted_on", "extracted_on")}
            {th("reviewed", "reviewed")}
            {can.edit && <th />}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              {showStore && <StoreCell id={r.store_id} />}
              <td className="nowrap">
                <EditableCell value={r.field} disabled={!can.edit} allowBlank={false} onSave={patch(r.id, "field")} />
              </td>
              <td className="wrap">
                <EditableCell value={r.value} kind="textarea" disabled={!can.edit} onSave={patch(r.id, "value")} />
              </td>
              <td className="nowrap">
                <EditableCell value={r.page} disabled={!can.edit} onSave={patch(r.id, "page")} />
              </td>
              <td className="wrap small">
                <EditableCell value={r.quote} kind="textarea" disabled={!can.edit} onSave={patch(r.id, "quote")} />
              </td>
              <td className="clip">
                <SourceLink link={r.source_link} label={r.source_file} page={r.page} />
              </td>
              <td className="nowrap">{fmtDate(r.extracted_on)}</td>
              <td>
                <ReviewChip value={r.reviewed} />
                {r.reviewed_by && <div className="small muted">{r.reviewed_by}</div>}
              </td>
              {can.edit && (
                <td className="nowrap">
                  {can.verify && r.reviewed !== "Verified" && (
                    <button className="small" onClick={() => act(() => api.post(`/lease-terms/${r.id}/verify`), `Verified ${r.field}.`)}>
                      Verify
                    </button>
                  )}{" "}
                  <button className="small danger" onClick={() => confirm(`Delete the ${r.field} row for ${r.store_id}?`) && act(() => api.del(`/lease-terms/${r.id}`))}>
                    Delete
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">No lease terms yet. They are filled by extraction, each with its page and quote.</div>}
    </div>
  );
}

export function AddLeaseTermButton({ storeId, onDone }: { storeId?: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>+ Add term</button>
      {open && (
        <FormDialog
          title="Add lease term"
          intro={<span className="muted">Every value needs its page and quote from a signed document.</span>}
          fields={[
            ...(storeId ? [] : [{ key: "store_id", label: "Store #", required: true }]),
            { key: "field", label: "Field", required: true, placeholder: "e.g. co_tenancy, radius, exclusive_use" },
            { key: "value", label: "Value", kind: "textarea" as const, required: true },
            { key: "page", label: "Page", required: true, placeholder: "e.g. 4 or Exhibit C p. 2" },
            { key: "source_file", label: "Source file", required: true },
            { key: "quote", label: "Quote", kind: "textarea" as const, required: true },
            { key: "source_link", label: "Source link", full: true },
          ]}
          onClose={() => setOpen(false)}
          onSubmit={async (v) => {
            await api.post("/lease-terms", { ...v, store_id: storeId ?? v.store_id });
            onDone();
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Critical Dates
export function CriticalDatesTable({ rows, showStore, onChange }: { rows: CriticalDateView[]; showStore?: boolean; onChange: () => void }) {
  const { can } = useSession();
  const act = useAction(onChange);
  const [resolving, setResolving] = useState<CriticalDateView | null>(null);
  const { sorted, th } = useSort(rows, { key: "event_date" });
  const patch = (id: string, k: string) => (v: string | null) => api.patch(`/critical-dates/${encodeURIComponent(id)}`, { [k]: v }).then(onChange);
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            {th("event_id", "event_id")}
            {showStore && th("store_id", "store_id")}
            {showStore && th("location_name", "location_name")}
            {th("event_type", "event_type")}
            {th("event_date", "event_date")}
            {th("days_until", "days_until", "formula")}
            {th("urgency", "urgency", "formula")}
            <th>notice_period</th>
            {th("verification", "verification")}
            {th("landlord", "landlord")}
            <th>source</th>
            <th>action_note</th>
            {th("status", "status")}
            {can.edit && <th />}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const retired = r.event_type === EVENT_LC_ONLY;
            return (
              <tr key={r.event_id} className={r.status === "Resolved" ? "done" : ""}>
                <td className="mono small nowrap">{r.event_id}</td>
                {showStore && <StoreCell id={r.store_id} />}
                {showStore && <td className="clip">{r.location_name}</td>}
                <td className={retired ? "retired nowrap" : "nowrap"} title={retired ? "Retired LeaseCake-only row: never shown on Alerts" : undefined}>
                  {r.event_type}
                </td>
                <td className="nowrap">
                  <EditableCell value={r.event_date} kind="date" display={fmtDate(r.event_date)} disabled={!can.edit || retired} onSave={patch(r.event_id, "event_date")} />
                </td>
                <td className="formula num">{fmtDays(r.days_until)}</td>
                <td className="formula">{r.status === "Resolved" ? <span className="chip ok">Resolved</span> : <UrgencyChip value={r.urgency} days={r.days_until} />}</td>
                <td className="clip" title={r.notice_period ?? ""}>
                  {r.notice_period}
                </td>
                <td className="small">{r.verification}</td>
                <td className="clip" title={r.landlord ?? ""}>
                  {r.landlord}
                </td>
                <td className="wrap small">
                  <EditableCell value={r.source} kind="textarea" placeholder="add source" disabled={!can.edit || retired} onSave={patch(r.event_id, "source")} />
                </td>
                <td className="wrap">
                  <EditableCell value={r.action_note} kind="textarea" disabled={!can.edit} onSave={patch(r.event_id, "action_note")} />
                  {r.status === "Resolved" && r.resolution_note && (
                    <div className="small" style={{ color: "var(--ok)" }}>
                      Resolved{r.resolved_by ? ` by ${r.resolved_by}` : ""}: {r.resolution_note}
                    </div>
                  )}
                </td>
                <td>{r.status}</td>
                {can.edit && (
                  <td className="nowrap">
                    {r.status === "Open" ? (
                      <button className="small" onClick={() => setResolving(r)}>
                        Resolve…
                      </button>
                    ) : (
                      <button className="small" onClick={() => act(() => api.patch(`/critical-dates/${encodeURIComponent(r.event_id)}`, { status: "Open" }), "Reopened.")}>
                        Reopen
                      </button>
                    )}{" "}
                    <button className="small danger" onClick={() => confirm(`Delete ${r.event_id}?`) && act(() => api.del(`/critical-dates/${encodeURIComponent(r.event_id)}`))}>
                      Delete
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && <div className="empty">No critical dates.</div>}
      {resolving && <ResolveDialog date={resolving} onClose={() => setResolving(null)} onDone={onChange} />}
    </div>
  );
}

export function AddCriticalDateButton({ storeId, onDone }: { storeId?: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>+ Add date</button>
      {open && (
        <FormDialog
          title="Add critical date"
          intro={
            <span className="muted">
              Only dates with a source document are treated as verified and can appear on Alerts. Extraction normally keeps these rows in step with Locations.
            </span>
          }
          fields={[
            ...(storeId ? [] : [{ key: "store_id", label: "Store #", required: true }]),
            { key: "event_type", label: "Event type", kind: "select" as const, options: EVENT_TYPES, required: true },
            { key: "event_date", label: "Date", kind: "date" as const, required: true },
            { key: "notice_period", label: "Notice period" },
            { key: "source", label: "Source document", placeholder: "e.g. 4012 - Second Amendment - 2023-03-01.pdf p. 2", full: true },
            { key: "action_note", label: "Action note", kind: "textarea" as const },
          ]}
          onClose={() => setOpen(false)}
          onSubmit={async (v) => {
            await api.post("/critical-dates", { ...v, store_id: storeId ?? v.store_id });
            onDone();
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Rent Schedule
export function RentTable({ rows, showStore, onChange }: { rows: RentRow[]; showStore?: boolean; onChange: () => void }) {
  const { can } = useSession();
  const act = useAction(onChange);
  const { sorted, th } = useSort(rows, { key: showStore ? "store_id" : "period_start" });
  const patch = (id: string, k: string) => (v: string | null) => api.patch(`/rent/${encodeURIComponent(id)}`, { [k]: v }).then(onChange);
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            {showStore && th("store_id", "store_id")}
            {th("period_label", "period_label")}
            {th("period_start", "start")}
            {th("period_end", "end")}
            {th("annual_rent", "annual_rent", "num")}
            {th("monthly_rent", "monthly_rent", "num")}
            {th("source_document", "source_document")}
            <th>page</th>
            <th>source_note</th>
            {th("verified", "verified")}
            {can.edit && <th />}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.rent_id}>
              {showStore && <StoreCell id={r.store_id} />}
              <td>
                <EditableCell value={r.period_label} disabled={!can.edit} onSave={patch(r.rent_id, "period_label")} />
              </td>
              <td className="nowrap">
                <EditableCell value={r.period_start} kind="date" display={fmtDate(r.period_start)} disabled={!can.edit} onSave={patch(r.rent_id, "period_start")} />
              </td>
              <td className="nowrap">
                <EditableCell value={r.period_end} kind="date" display={fmtDate(r.period_end)} disabled={!can.edit} onSave={patch(r.rent_id, "period_end")} />
              </td>
              <td className="num">
                <EditableCell value={r.annual_rent} kind="number" display={fmtMoney(r.annual_rent, 2)} disabled={!can.edit} onSave={patch(r.rent_id, "annual_rent")} />
              </td>
              <td className="num">
                <EditableCell value={r.monthly_rent} kind="number" display={fmtMoney(r.monthly_rent, 2)} disabled={!can.edit} onSave={patch(r.rent_id, "monthly_rent")} />
              </td>
              <td className="clip" title={r.source_document ?? ""}>
                {r.source_document}
              </td>
              <td className="nowrap">{r.page}</td>
              <td className="wrap small">{r.source_note}</td>
              <td>
                {can.verify ? (
                  <EditableCell value={r.verified} kind="select" options={["No", "Yes"]} onSave={patch(r.rent_id, "verified")} />
                ) : (
                  (r.verified ?? "")
                )}
              </td>
              {can.edit && (
                <td>
                  <button className="small danger" onClick={() => confirm(`Delete rent row "${r.period_label ?? r.rent_id}"?`) && act(() => api.del(`/rent/${encodeURIComponent(r.rent_id)}`))}>
                    Delete
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">No rent schedule rows.</div>}
    </div>
  );
}

export function AddRentButton({ storeId, onDone }: { storeId?: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>+ Add rent period</button>
      {open && (
        <FormDialog
          title="Add rent period"
          fields={[
            ...(storeId ? [] : [{ key: "store_id", label: "Store #", required: true }]),
            { key: "period_label", label: "Period", required: true, placeholder: "e.g. Lease Years 1-5" },
            { key: "period_start", label: "Start", kind: "date" as const },
            { key: "period_end", label: "End", kind: "date" as const },
            { key: "annual_rent", label: "Annual rent", kind: "number" as const },
            { key: "monthly_rent", label: "Monthly rent", kind: "number" as const },
            { key: "source_document", label: "Source document", required: true },
            { key: "page", label: "Page", required: true },
            { key: "source_note", label: "Note", kind: "textarea" as const },
          ]}
          onClose={() => setOpen(false)}
          onSubmit={async (v) => {
            await api.post("/rent", { ...v, store_id: storeId ?? v.store_id });
            onDone();
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Mason Cleanup
export function CleanupTable({ rows, showStore, onChange }: { rows: CleanupView[]; showStore?: boolean; onChange: () => void }) {
  const { can, meta } = useSession();
  const act = useAction(onChange);
  const order: Record<string, number> = { URGENT: 0, High: 1, Medium: 2, Low: 3 };
  const { sorted, th } = useSort(rows, { key: "effective_priority" }, { effective_priority: (r) => order[r.effective_priority] * 10 + (r.status === "Done" ? 100 : 0) });
  const patch = (id: number, k: string) => (v: string | null) => api.patch(`/cleanup/${id}`, { [k]: v }).then(onChange);
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            {showStore && th("store_id", "store_id")}
            {th("effective_priority", "priority")}
            {th("issue_type", "issue_type")}
            <th>file</th>
            <th>detail</th>
            <th>suggested_action</th>
            {th("status", "status")}
            {th("created_at", "added")}
            {can.edit && <th />}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id} className={r.status === "Done" ? "done" : ""}>
              {showStore && <StoreCell id={r.store_id} />}
              <td className="nowrap">
                <PriorityChip value={r.effective_priority} base={r.priority} />
                {can.edit && r.effective_priority !== r.priority && <div className="small muted">set: {r.priority}</div>}
                {can.edit && (
                  <div style={{ marginTop: 2 }}>
                    <EditableCell value={r.priority} kind="select" options={meta?.priorities ?? []} allowBlank={false} display={<span className="small muted">change</span>} onSave={patch(r.id, "priority")} />
                  </div>
                )}
              </td>
              <td className="nowrap">{r.issue_type}</td>
              <td className="clip" title={r.file_title ?? ""}>
                {r.link ? (
                  <a href={r.link} target="_blank" rel="noreferrer noopener">
                    {r.file_title || "Open"}
                  </a>
                ) : (
                  r.file_title
                )}
              </td>
              <td className="wrap">
                <EditableCell value={r.detail} kind="textarea" disabled={!can.edit} onSave={patch(r.id, "detail")} />
              </td>
              <td className="wrap">
                <EditableCell value={r.suggested_action} kind="textarea" disabled={!can.edit} onSave={patch(r.id, "suggested_action")} />
              </td>
              <td className="nowrap">
                {can.edit ? (
                  <select value={r.status} onChange={(e) => act(() => api.patch(`/cleanup/${r.id}`, { status: e.target.value }))} aria-label="Status">
                    {(meta?.cleanup_statuses ?? []).map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                ) : (
                  r.status
                )}
              </td>
              <td className="small muted nowrap">
                {fmtStamp(r.created_at)}
                <div>{r.created_by}</div>
              </td>
              {can.edit && (
                <td>
                  <button className="small danger" onClick={() => confirm("Delete this cleanup item?") && act(() => api.del(`/cleanup/${r.id}`))}>
                    Delete
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">No cleanup items.</div>}
    </div>
  );
}

export function AddCleanupButton({ storeId, onDone }: { storeId?: string; onDone: () => void }) {
  const { meta } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>+ Add item</button>
      {open && (
        <FormDialog
          title="Add cleanup item"
          intro={<span className="muted">Priority becomes URGENT automatically when the store's notice deadline or expiration is within 180 days or has passed.</span>}
          fields={[
            ...(storeId ? [] : [{ key: "store_id", label: "Store #" }]),
            { key: "issue_type", label: "Issue type", kind: "select" as const, options: meta?.issue_types ?? [], required: true },
            { key: "priority", label: "Priority", kind: "select" as const, options: ["High", "Medium", "Low"], required: true },
            { key: "file_title", label: "File" },
            { key: "link", label: "Link" },
            { key: "detail", label: "Detail", kind: "textarea" as const },
            { key: "suggested_action", label: "Suggested action", kind: "textarea" as const },
          ]}
          initial={{ priority: "Medium" }}
          onClose={() => setOpen(false)}
          onSubmit={async (v) => {
            await api.post("/cleanup", { ...v, store_id: storeId ?? (v.store_id || null) });
            onDone();
          }}
        />
      )}
    </>
  );
}
