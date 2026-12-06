import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { URGENCY_LEVELS } from "../../shared/constants";
import type { LocationView } from "../../shared/types";
import { api, useApi } from "../api";
import { EditableCell } from "../components/EditableCell";
import { ErrorBox, fmtDate, fmtMoney, fmtNum, Loading, matches, Modal, PageHead, ReviewChip, UrgencyChip, useSort, useToast } from "../components/ui";
import { LOCATION_COLUMNS, type LocationCol } from "../columns";
import { useSession } from "../session";

type Row = LocationView & { open_cleanup: number; document_count: number };

export function LocationsPage() {
  const { data, error, reload, setData } = useApi<{ as_of: string; locations: Row[] }>("/locations");
  const { can, meta } = useSession();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [allCols, setAllCols] = useState(false);
  const [showRetired, setShowRetired] = useState(false);
  const [adding, setAdding] = useState(false);
  const urgency = params.get("urgency") ?? "";
  const review = params.get("review") ?? "";
  const state = params.get("state") ?? "";
  const navigate = useNavigate();
  const toast = useToast();

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const rows = data?.locations ?? [];
  const states = useMemo(() => [...new Set(rows.map((r) => r.state).filter(Boolean))].sort() as string[], [rows]);
  const filtered = rows.filter(
    (r) =>
      matches(q, r.store_id, r.location_name, r.city, r.state, r.landlord, r.address) &&
      (!urgency || r.urgency === urgency) &&
      (!state || r.state === state) &&
      (!review || (review === "verified" ? r.review_status === meta?.review_verified : r.review_status !== meta?.review_verified)),
  );
  const { sorted, th } = useSort(filtered, { key: "sort_order" }, {
    urgency: (r) => ["Critical", "Watch", "Monitor", "Longer", "Gap"].indexOf(r.urgency),
  });

  const cols = LOCATION_COLUMNS.filter((c) => (allCols || c.key_view) && (showRetired || c.kind !== "retired"));

  const save = async (storeId: string, key: string, value: string | null) => {
    const res = await api.patch<{ critical_dates?: string[] }>(`/locations/${encodeURIComponent(storeId)}`, { [key]: value });
    res.critical_dates?.forEach((n) => toast.ok(n));
    await reload();
  };

  const cell = (r: Row, c: LocationCol) => {
    const v = (r as unknown as Record<string, unknown>)[c.key];
    const editable = can.edit && ["text", "long", "date", "number", "money", "select"].includes(c.kind) && c.key !== "store_id";
    switch (c.kind) {
      case "formula":
        return (
          <td key={c.key} className="formula num">
            {v == null ? "" : String(v)}
          </td>
        );
      case "urgency":
        return (
          <td key={c.key}>
            <UrgencyChip value={r.urgency} />
          </td>
        );
      case "review":
        return (
          <td key={c.key}>
            <ReviewChip value={r.review_status} />
          </td>
        );
      case "link": {
        const label = (r as unknown as Record<string, string | null>)[c.labelKey!];
        return (
          <td key={c.key} className="clip">
            {v ? (
              <a href={String(v)} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                {label || "Open"}
              </a>
            ) : (
              <span className="muted">{label}</span>
            )}
          </td>
        );
      }
      case "retired":
        return (
          <td key={c.key} className="retired clip" title="Retired LeaseCake column: reference only, never updated">
            {v == null ? "" : String(v)}
          </td>
        );
      default: {
        const display =
          c.kind === "date" ? fmtDate(v as string) : c.kind === "money" ? fmtMoney(v as number, 2) : c.kind === "number" ? fmtNum(v as number) : undefined;
        const kind = c.kind === "date" ? "date" : c.kind === "money" || c.kind === "number" ? "number" : c.kind === "select" ? "select" : c.kind === "long" ? "textarea" : "text";
        const className = [c.kind === "money" || c.kind === "number" ? "num" : "", c.kind === "long" ? "clip" : "", c.key === "store_id" ? "sticky-col" : ""].join(" ");
        if (c.key === "store_id") {
          return (
            <td key={c.key} className={className}>
              <Link to={`/stores/${encodeURIComponent(r.store_id)}`} onClick={(e) => e.stopPropagation()}>
                <b>{r.store_id}</b>
              </Link>
              {r.data_flags && (
                <span title={r.data_flags} style={{ marginLeft: 6, color: "#b54708" }}>
                  ⚑
                </span>
              )}
            </td>
          );
        }
        return (
          <td key={c.key} className={className} title={c.kind === "long" && v ? String(v) : undefined} onClick={(e) => editable && e.stopPropagation()}>
            <EditableCell
              value={v as string | number | null}
              kind={kind}
              options={c.options === "portfolio_statuses" ? meta?.portfolio_statuses : undefined}
              display={display}
              placeholder=""
              disabled={!editable}
              onSave={(nv) => save(r.store_id, c.key, nv)}
            />
          </td>
        );
      }
    }
  };

  return (
    <>
      <PageHead
        title="Locations"
        sub={data ? `${rows.length} stores · dates and urgency calculated for ${fmtDate(data.as_of)} (Eastern)` : undefined}
        actions={
          can.edit && (
            <button className="primary" onClick={() => setAdding(true)}>
              + Add store
            </button>
          )
        }
      />
      <div className="toolbar">
        <input type="search" placeholder="Search store, name, city, landlord…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={urgency} onChange={(e) => setParam("urgency", e.target.value)} aria-label="Urgency">
          <option value="">All urgency</option>
          {URGENCY_LEVELS.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
        <select value={review} onChange={(e) => setParam("review", e.target.value)} aria-label="Review status">
          <option value="">Any review status</option>
          <option value="pending">Not yet Verified</option>
          <option value="verified">Verified</option>
        </select>
        <select value={state} onChange={(e) => setParam("state", e.target.value)} aria-label="State">
          <option value="">All states</option>
          {states.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <div className="seg">
          <button className={!allCols ? "on" : ""} onClick={() => setAllCols(false)}>
            Key columns
          </button>
          <button className={allCols ? "on" : ""} onClick={() => setAllCols(true)}>
            All columns A–AB
          </button>
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Retired LeaseCake columns
        </label>
        <span className="muted small right">Grey columns are calculated. Click a cell to edit.</span>
      </div>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {!data ? (
        <Loading />
      ) : (
        <div className="table-wrap tall">
          <table className="grid wrap-head">
            <thead>
              <tr>
                {cols.map((c) =>
                  th(
                    c.key === "urgency" ? "urgency" : c.key,
                    <>
                      <span className="col-letter">{c.letter}</span>
                      {c.header.replace(/_/g, "_\u200b")}
                    </>,
                    c.kind === "formula" ? "formula" : c.kind === "retired" ? "retired" : c.key === "store_id" ? "sticky-col" : "",
                  ),
                )}
                <th>Open cleanup</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.store_id} className="clickable" onClick={() => navigate(`/stores/${encodeURIComponent(r.store_id)}`)}>
                  {cols.map((c) => cell(r, c))}
                  <td className="num">{r.open_cleanup || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!sorted.length && <div className="empty">{rows.length ? "No stores match these filters." : "No stores yet. Import the Google Sheet or add a store."}</div>}
          <div className="table-foot">
            Showing {sorted.length} of {rows.length}
          </div>
        </div>
      )}
      {adding && (
        <AddStoreDialog
          onClose={() => setAdding(false)}
          onDone={(id) => {
            toast.ok(`Added ${id}.`);
            setData(null);
            navigate(`/stores/${encodeURIComponent(id)}`);
          }}
        />
      )}
    </>
  );
}

function AddStoreDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [f, setF] = useState({ store_id: "", location_name: "", state: "", city: "", address: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post("/locations", { ...f, portfolio_status: "Tracked" });
      onDone(f.store_id.trim());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add store"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !f.store_id.trim()} onClick={submit}>
            Add store
          </button>
        </>
      }
    >
      <p className="muted">Lease dates and rent come from documents: add the store, then upload its lease and run extraction.</p>
      <div className="form-grid">
        <label className="field">
          <span>Store #</span>
          <input value={f.store_id} onChange={set("store_id")} autoFocus />
        </label>
        <label className="field">
          <span>Location name</span>
          <input value={f.location_name} onChange={set("location_name")} />
        </label>
        <label className="field">
          <span>State</span>
          <input value={f.state} onChange={set("state")} maxLength={2} />
        </label>
        <label className="field">
          <span>City</span>
          <input value={f.city} onChange={set("city")} />
        </label>
      </div>
      <div className="spacer" />
      <label className="field">
        <span>Address</span>
        <input value={f.address} onChange={set("address")} />
      </label>
      {err && (
        <div className="banner error" style={{ marginTop: 12 }}>
          {err}
        </div>
      )}
    </Modal>
  );
}
