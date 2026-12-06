import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { REVIEW_VERIFIED } from "../../shared/constants";
import type {
  AuditRow,
  CleanupView,
  CriticalDateView,
  DocumentRow,
  ExclusionRow,
  ExtractionRunRow,
  LeaseTermRow,
  LocationView,
  RentRow,
  RunReport,
} from "../../shared/types";
import { api, useApi } from "../api";
import { DocumentsTable, UploadBox, canExtract } from "../components/DocumentsPanel";
import { EditableCell } from "../components/EditableCell";
import { RunCard } from "../components/RunCard";
import {
  AddCleanupButton,
  AddCriticalDateButton,
  AddLeaseTermButton,
  AddRentButton,
  CleanupTable,
  CriticalDatesTable,
  LeaseTermsTable,
  RentTable,
  SourceLink,
} from "../components/tables";
import { ErrorBox, fmtDate, fmtDays, fmtMoney, fmtNum, fmtStamp, Loading, Modal, ReviewChip, UrgencyChip, useToast } from "../components/ui";
import { FIELD_LABELS, TERM_FOR_FIELD } from "../columns";
import { useSession } from "../session";

type Run = ExtractionRunRow & { report?: RunReport | null };
interface Bundle {
  as_of: string;
  location: LocationView | null;
  exclusion: ExclusionRow | null;
  lease_terms: LeaseTermRow[];
  critical_dates: CriticalDateView[];
  rent_schedule: RentRow[];
  documents: DocumentRow[];
  cleanup: CleanupView[];
  runs: Run[];
  history: AuditRow[];
}

type Tab = "abstract" | "documents" | "terms" | "dates" | "rent" | "cleanup" | "history";

const ABSTRACT_FIELDS: { key: string; kind: "text" | "textarea" | "date" | "number" | "select"; money?: boolean; hint?: string }[] = [
  { key: "location_name", kind: "text" },
  { key: "address", kind: "text" },
  { key: "city", kind: "text" },
  { key: "state", kind: "text" },
  { key: "portfolio_status", kind: "select" },
  { key: "landlord", kind: "textarea" },
  { key: "sqft", kind: "number" },
  { key: "lease_commencement", kind: "date", hint: "Only if stated in a document" },
  { key: "lease_expiration", kind: "date", hint: "Stated, or stated commencement + stated term" },
  { key: "expiration_basis", kind: "textarea" },
  { key: "options", kind: "textarea" },
  { key: "notice_period", kind: "textarea" },
  { key: "renewal_notice_deadline", kind: "date", hint: "May be computed: expiration minus notice period" },
  { key: "base_rent_monthly", kind: "number", money: true },
  { key: "base_rent_annual", kind: "number", money: true },
  { key: "rent_note", kind: "textarea" },
  { key: "security_deposit", kind: "text" },
  { key: "data_flags", kind: "textarea" },
];

const LINKS = [
  { url: "lease_url", label: "lease_label", title: "Lease" },
  { url: "amendment_url", label: "amendment_label", title: "Amendments" },
  { url: "commencement_url", label: "commencement_label", title: "Commencement Letter" },
  { url: "drive_folder_url", label: "drive_folder_label", title: "Drive folder" },
];

export function StorePage() {
  const { storeId = "" } = useParams();
  const { data, error, reload } = useApi<Bundle>(`/locations/${encodeURIComponent(storeId)}`);
  const { can, meta } = useSession();
  const [tab, setTab] = useState<Tab>("abstract");
  const [verifying, setVerifying] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [freshRun, setFreshRun] = useState<Run | null>(null);
  const toast = useToast();
  const navigate = useNavigate();

  const termsByField = useMemo(() => {
    const m = new Map<string, LeaseTermRow>();
    for (const t of data?.lease_terms ?? []) m.set(t.field, t);
    return m;
  }, [data]);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const loc = data.location;
  const pendingTerms = data.lease_terms.filter((t) => t.reviewed !== REVIEW_VERIFIED).length;
  const openCleanup = data.cleanup.filter((c) => c.status !== "Done").length;
  const extractable = data.documents.filter(canExtract);
  const activeRun = data.runs.find((r) => r.status === "queued" || r.status === "running");
  const extractionReady = meta?.extraction.configured ?? false;

  const save = (key: string) => async (value: string | null) => {
    const res = await api.patch<{ critical_dates?: string[] }>(`/locations/${encodeURIComponent(storeId)}`, { [key]: value });
    res.critical_dates?.forEach((n) => toast.ok(n));
    await reload();
  };

  const startRun = async (opts: { force?: boolean; ids?: number[] }) => {
    try {
      const res = await api.post<{ run: Run }>("/extraction/runs", { store_id: storeId, force: opts.force, document_ids: opts.ids });
      setFreshRun(res.run);
      setSelected(new Set());
      setTab("documents");
      toast.ok(`Extraction run #${res.run.id} started.`);
      await reload();
    } catch (e) {
      toast.err(e as Error);
    }
  };

  const nextDate = (iso: string | null | undefined, days: number | null | undefined) =>
    iso ? (
      <>
        {fmtDate(iso)} <span className="small muted">({fmtDays(days)})</span>
      </>
    ) : (
      <span className="muted">—</span>
    );

  const tabBtn = (t: Tab, label: string, badge?: number) => (
    <button className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
      {label} {badge ? <span className="badge">{badge}</span> : null}
    </button>
  );

  return (
    <>
      <div className="small" style={{ marginBottom: 6 }}>
        <Link to="/locations">← Locations</Link>
      </div>
      <div className="store-head">
        <div className="ident">
          <h1>
            {storeId} <span style={{ fontWeight: 400 }}>{loc?.location_name}</span>
            {loc && <UrgencyChip value={loc.urgency} />}
          </h1>
          <div className="addr">{loc ? [loc.address, loc.city, loc.state].filter(Boolean).join(", ") : "Not on the Locations tab"}</div>
          {loc && (
            <div className="row" style={{ marginTop: 6 }}>
              <ReviewChip value={loc.review_status} />
              {loc.verified_by && loc.review_status === REVIEW_VERIFIED && (
                <span className="small muted">
                  by {loc.verified_by} {fmtStamp(loc.verified_at)}
                </span>
              )}
            </div>
          )}
        </div>
        {loc && (
          <div className="kpis">
            <div className="kpi">
              <div className="k">Notice deadline</div>
              <div className="v">{nextDate(loc.renewal_notice_deadline, loc.days_to_notice)}</div>
            </div>
            <div className="kpi">
              <div className="k">Expiration</div>
              <div className="v">{nextDate(loc.lease_expiration, loc.days_to_expiration)}</div>
            </div>
            <div className="kpi">
              <div className="k">Months left</div>
              <div className="v">{loc.months_remaining ?? "—"}</div>
            </div>
            <div className="kpi">
              <div className="k">Base rent / mo</div>
              <div className="v">{fmtMoney(loc.base_rent_monthly) || "—"}</div>
            </div>
          </div>
        )}
      </div>

      <div className="row" style={{ marginBottom: 14 }}>
        {can.edit && !data.exclusion && (
          <button
            className="primary"
            disabled={!!activeRun || !extractable.length || !extractionReady}
            title={!extractable.length ? "Upload a PDF or Word file first" : !extractionReady ? "Extraction is not configured (no API key)" : undefined}
            onClick={() => startRun({})}
          >
            {activeRun ? "Extraction running…" : "Run extraction"}
          </button>
        )}
        {can.edit && !data.exclusion && extractable.length > 0 && (
          <button disabled={!!activeRun || !extractionReady} onClick={() => confirm("Re-read every document from scratch? This costs more than a normal run.") && startRun({ force: true })}>
            Re-read all documents
          </button>
        )}
        {can.edit && !data.exclusion && !extractable.length && <span className="small muted">Upload the signed lease PDFs on the Documents tab to run extraction.</span>}
        {can.edit && !data.exclusion && extractable.length > 0 && !extractionReady && <span className="small danger-text">Extraction is off: no Anthropic API key is set.</span>}
        {can.verify && loc && loc.review_status !== REVIEW_VERIFIED && (
          <button onClick={() => setVerifying(true)} style={{ borderColor: "#9ccfae", color: "var(--ok)" }}>
            ✓ Mark Verified
          </button>
        )}
        {can.verify && loc?.review_status === REVIEW_VERIFIED && (
          <button
            onClick={async () => {
              await api.post(`/locations/${encodeURIComponent(storeId)}/needs-review`).catch((e) => toast.err(e));
              await reload();
            }}
          >
            Send back for review
          </button>
        )}
        {can.admin && loc && (
          <button
            className="danger right"
            onClick={async () => {
              if (!confirm(`Remove ${storeId} from Locations? Its lease terms, critical dates and rent rows are deleted; documents and cleanup items are kept.`)) return;
              try {
                await api.del(`/locations/${encodeURIComponent(storeId)}`);
                navigate("/locations");
              } catch (e) {
                toast.err(e as Error);
              }
            }}
          >
            Remove store
          </button>
        )}
      </div>

      {data.exclusion && (
        <div className="banner warn">
          <div>
            <b>{data.exclusion.kind === "pipeline_only" ? "Pipeline only." : data.exclusion.kind === "terminated" ? "Terminated." : "Excluded."}</b> {data.exclusion.note}{" "}
            {data.exclusion.kind === "pipeline_only" ? "Track it on the Pipeline tab, not Locations." : "This store is not tracked and extraction is disabled."}
          </div>
        </div>
      )}
      {!loc && !data.exclusion && (
        <div className="banner info">This store has documents but no Locations row yet. Running extraction creates the row from the documents.</div>
      )}
      {loc?.data_flags && (
        <div className="banner warn">
          <div>
            <b>Data flags</b>
            <div className="flags">{loc.data_flags}</div>
          </div>
        </div>
      )}
      {freshRun && tab !== "documents" && <RunCard run={data.runs.find((r) => r.id === freshRun.id) ?? freshRun} onFinished={reload} />}

      <div className="tabs" role="tablist">
        {tabBtn("abstract", "Abstract")}
        {tabBtn("documents", "Documents", data.documents.length)}
        {tabBtn("terms", "Lease Terms", data.lease_terms.length)}
        {tabBtn("dates", "Critical Dates", data.critical_dates.length)}
        {tabBtn("rent", "Rent Schedule", data.rent_schedule.length)}
        {tabBtn("cleanup", "Cleanup", openCleanup)}
        {tabBtn("history", "History")}
      </div>

      {tab === "abstract" &&
        (loc ? (
          <div className="panel">
            <div className="abstract">
              <div className="k">Field</div>
              <div className="k">Value</div>
              <div className="k">Source (Lease Terms)</div>
              {ABSTRACT_FIELDS.map((f) => {
                const v = (loc as unknown as Record<string, string | number | null>)[f.key];
                const term = (TERM_FOR_FIELD[f.key] ?? []).map((t) => termsByField.get(t)).find(Boolean);
                const display =
                  f.kind === "date" ? fmtDate(v as string) : f.money ? fmtMoney(v as number, 2) : f.kind === "number" ? fmtNum(v as number) : f.key === "data_flags" ? <span className="flags">{v}</span> : undefined;
                return (
                  <FieldRow key={f.key} label={FIELD_LABELS[f.key] ?? f.key} hint={f.hint}>
                    <EditableCell
                      value={v}
                      kind={f.kind}
                      options={f.key === "portfolio_status" ? meta?.portfolio_statuses : undefined}
                      display={display}
                      disabled={!can.edit}
                      onSave={save(f.key)}
                    />
                    <div className="src">
                      {term ? (
                        <>
                          <SourceLink link={term.source_link} label={term.source_file} page={term.page} />
                          {term.page && <> · p. {term.page.replace(/^p\.?\s*/i, "")}</>}
                          {term.quote && (
                            <div>
                              <q>{term.quote}</q>
                            </div>
                          )}
                        </>
                      ) : null}
                    </div>
                  </FieldRow>
                );
              })}
              {LINKS.map((l) => {
                const url = (loc as unknown as Record<string, string | null>)[l.url];
                const label = (loc as unknown as Record<string, string | null>)[l.label];
                return (
                  <FieldRow key={l.url} label={l.title}>
                    <div>
                      {url ? (
                        <a href={url} target="_blank" rel="noreferrer noopener">
                          {label || "Open"}
                        </a>
                      ) : (
                        <span className="muted">{label || "—"}</span>
                      )}
                    </div>
                    <div className="src">
                      {can.edit && (
                        <>
                          <div className="line-clip">
                            <span>Link:</span>
                            <span title={url ?? undefined}>
                              <EditableCell value={url} placeholder="add URL" onSave={save(l.url)} />
                            </span>
                          </div>
                          <div className="line-clip">
                            <span>Label:</span>
                            <span>
                              <EditableCell value={label} placeholder="add label" onSave={save(l.label)} />
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  </FieldRow>
                );
              })}
            </div>
            {(loc.lc_expiration || loc.lc_notice_deadline || loc.lc_rent_monthly || loc.lc_conflicts) && (
              <div className="panel-body small muted" style={{ background: "#f6f6f6" }}>
                <b>Retired LeaseCake values (reference only, never used):</b> expiration {loc.lc_expiration ?? "—"} · notice {loc.lc_notice_deadline ?? "—"} · rent{" "}
                {loc.lc_rent_monthly ?? "—"}
                {loc.lc_conflicts ? ` · ${loc.lc_conflicts}` : ""}
              </div>
            )}
          </div>
        ) : (
          <div className="empty">No Locations row for {storeId}.</div>
        ))}

      {tab === "documents" && (
        <>
          {can.edit && !data.exclusion && (
            <UploadBox
              storeId={storeId}
              canRunExtraction={extractionReady}
              onUploaded={(run) => {
                if (run) setFreshRun(run);
                void reload();
              }}
            />
          )}
          {can.edit && selected.size > 0 && (
            <div className="banner info">
              <div className="grow">{selected.size} selected.</div>
              <button className="primary small" disabled={!!activeRun} onClick={() => startRun({ force: true, ids: [...selected] })}>
                Re-read selected
              </button>
              <button className="small" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          )}
          <DocumentsTable docs={data.documents} selectable={can.edit} selected={selected} onSelect={setSelected} onChange={reload} />
          <div className="spacer" />
          <h3 style={{ marginBottom: 8 }}>Extraction runs</h3>
          {data.runs.length ? data.runs.map((r, i) => <RunCard key={r.id} run={r} defaultOpen={i === 0 && !freshRun} onFinished={reload} />) : <div className="muted">No runs yet.</div>}
        </>
      )}

      {tab === "terms" && (
        <>
          <div className="toolbar">
            {can.edit && <AddLeaseTermButton storeId={storeId} onDone={reload} />}
            <span className="muted small right">{pendingTerms} pending review</span>
          </div>
          <LeaseTermsTable rows={data.lease_terms} onChange={reload} />
        </>
      )}

      {tab === "dates" && (
        <>
          <div className="toolbar">{can.edit && <AddCriticalDateButton storeId={storeId} onDone={reload} />}</div>
          <CriticalDatesTable rows={data.critical_dates} onChange={reload} />
        </>
      )}

      {tab === "rent" && (
        <>
          <div className="toolbar">{can.edit && <AddRentButton storeId={storeId} onDone={reload} />}</div>
          <RentTable rows={data.rent_schedule} onChange={reload} />
        </>
      )}

      {tab === "cleanup" && (
        <>
          <div className="toolbar">{can.edit && <AddCleanupButton storeId={storeId} onDone={reload} />}</div>
          <CleanupTable rows={data.cleanup} onChange={reload} />
        </>
      )}

      {tab === "history" && <HistoryTable rows={data.history} />}

      {verifying && loc && (
        <VerifyDialog
          storeId={storeId}
          pendingTerms={pendingTerms}
          onClose={() => setVerifying(false)}
          onDone={() => {
            toast.ok(`${storeId} marked Verified.`);
            void reload();
          }}
        />
      )}
    </>
  );
}

function FieldRow({ label, hint, children }: { label: string; hint?: string; children: [React.ReactNode, React.ReactNode] }) {
  return (
    <>
      <div className="k">
        {label}
        {hint && <small>{hint}</small>}
      </div>
      <div>{children[0]}</div>
      <div>{children[1]}</div>
    </>
  );
}

function VerifyDialog({ storeId, pendingTerms, onClose, onDone }: { storeId: string; pendingTerms: number; onClose: () => void; onDone: () => void }) {
  const [includeTerms, setIncludeTerms] = useState(true);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Modal
      title={`Mark ${storeId} Verified`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api.post(`/locations/${encodeURIComponent(storeId)}/verify`, { include_lease_terms: includeTerms });
                onDone();
                onClose();
              } catch (e) {
                toast.err(e as Error);
              } finally {
                setBusy(false);
              }
            }}
          >
            Mark Verified
          </button>
        </>
      }
    >
      <p>Confirm you have checked this store's Locations row against the signed documents. Your name and the time are recorded.</p>
      {pendingTerms > 0 && (
        <label className="checkbox">
          <input type="checkbox" checked={includeTerms} onChange={(e) => setIncludeTerms(e.target.checked)} /> Also mark the {pendingTerms} pending Lease Terms row
          {pendingTerms === 1 ? "" : "s"} Verified
        </label>
      )}
    </Modal>
  );
}

export function HistoryTable({ rows, showStore }: { rows: AuditRow[]; showStore?: boolean }) {
  const short = (v: string | null) => {
    if (v == null) return <span className="muted">blank</span>;
    const s = v.length > 160 ? `${v.slice(0, 160)}…` : v;
    return <span title={v}>{s}</span>;
  };
  return (
    <div className="table-wrap">
      <table className="grid">
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            {showStore && <th>Store</th>}
            <th>What</th>
            <th>Change</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="nowrap small">{fmtStamp(r.at)}</td>
              <td className="nowrap">
                {r.actor} {r.actor_type !== "user" && <span className={`chip ${r.actor_type === "ai" ? "ai" : "neutral"}`}>{r.actor_type === "ai" ? "AI" : r.actor_type}</span>}
              </td>
              {showStore && (
                <td className="nowrap">
                  {r.store_id && (
                    <Link to={`/stores/${encodeURIComponent(r.store_id)}`}>
                      <b>{r.store_id}</b>
                    </Link>
                  )}
                </td>
              )}
              <td className="nowrap small">
                {r.entity.replace(/_/g, " ")}
                {r.field ? ` · ${r.field}` : ""}
              </td>
              <td className="wrap small">
                {r.field ? (
                  <>
                    {short(r.old_value)} → <b>{short(r.new_value)}</b>
                  </>
                ) : (
                  r.new_value && short(r.new_value)
                )}
              </td>
              <td className="wrap small muted">{r.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">No changes recorded yet.</div>}
    </div>
  );
}
