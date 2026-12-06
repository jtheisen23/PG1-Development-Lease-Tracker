// Pipeline, Acquisitions, Sources and any other tab brought over from the sheet: columns kept as they were.

import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, useApi } from "../api";
import { EditableCell } from "../components/EditableCell";
import { ErrorBox, fmtStamp, Loading, matches, Modal, PageHead, useToast } from "../components/ui";
import { useSession } from "../session";

type Row = { id: number; _updated_at: string; _updated_by: string | null } & Record<string, string | null>;

const SUBTITLES: Record<string, string> = {
  Pipeline: "Deals not yet on Locations (LOI stage and earlier). Store 6125 lives here until a lease is signed.",
  Acquisitions: "Acquisition targets and their status.",
  Sources: "Where documents and information came from.",
};

export function TabPage() {
  const { tab = "" } = useParams();
  const { data, error, reload } = useApi<{ tab: string; columns: string[]; rows: Row[] }>(`/tabs/${encodeURIComponent(tab)}`);
  const { can } = useSession();
  const [q, setQ] = useState("");
  const [editCols, setEditCols] = useState(false);
  const toast = useToast();
  const base = `/tabs/${encodeURIComponent(tab)}`;

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const rows = data.rows.filter((r) => matches(q, ...data.columns.map((c) => r[c])));

  return (
    <>
      <PageHead
        title={tab}
        sub={SUBTITLES[tab]}
        actions={
          can.edit && (
            <>
              <button onClick={() => setEditCols(true)}>Edit columns</button>
              <button
                className="primary"
                onClick={async () => {
                  try {
                    await api.post(`${base}/rows`, {});
                    await reload();
                  } catch (e) {
                    toast.err(e as Error);
                  }
                }}
              >
                + Add row
              </button>
            </>
          )
        }
      />
      <div className="toolbar">
        <input type="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="muted small right">
          {rows.length} of {data.rows.length}
        </span>
      </div>
      <div className="table-wrap tall">
        <table className="grid">
          <thead>
            <tr>
              {data.columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
              <th>Updated</th>
              {can.edit && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {data.columns.map((c) => {
                  const v = r[c] ?? null;
                  const isUrl = typeof v === "string" && /^https?:\/\//i.test(v);
                  return (
                    <td key={c} className={v && v.length > 40 ? "wrap" : ""}>
                      <EditableCell
                        value={v}
                        kind={v && v.length > 60 ? "textarea" : "text"}
                        disabled={!can.edit}
                        placeholder=""
                        display={
                          isUrl ? (
                            <a href={v!} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
                              {v!.length > 50 ? `${v!.slice(0, 50)}…` : v}
                            </a>
                          ) : undefined
                        }
                        onSave={async (nv) => {
                          await api.patch(`${base}/rows/${r.id}`, { [c]: nv });
                          await reload();
                        }}
                      />
                    </td>
                  );
                })}
                <td className="small muted nowrap">
                  {fmtStamp(r._updated_at)}
                  <div>{r._updated_by}</div>
                </td>
                {can.edit && (
                  <td>
                    <button
                      className="small danger"
                      onClick={async () => {
                        if (!confirm("Delete this row?")) return;
                        try {
                          await api.del(`${base}/rows/${r.id}`);
                          await reload();
                        } catch (e) {
                          toast.err(e as Error);
                        }
                      }}
                    >
                      Delete
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <div className="empty">No rows yet.</div>}
      </div>
      {editCols && <ColumnsDialog tab={tab} columns={data.columns} onClose={() => setEditCols(false)} onDone={reload} />}
    </>
  );
}

function ColumnsDialog({ tab, columns, onClose, onDone }: { tab: string; columns: string[]; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState(columns.join("\n"));
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      title={`${tab} columns`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            onClick={async () => {
              try {
                await api.put(`/tabs/${encodeURIComponent(tab)}/columns`, { columns: text.split("\n") });
                onDone();
                onClose();
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          >
            Save columns
          </button>
        </>
      }
    >
      <p className="muted">One column per line, in order. Removing a column hides it; the values stay stored and come back if you add the column again.</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} style={{ width: "100%" }} />
      {err && <div className="banner error">{err}</div>}
    </Modal>
  );
}
