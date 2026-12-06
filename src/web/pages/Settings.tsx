import { useState } from "react";
import type { ExclusionRow } from "../../shared/types";
import { api, useApi } from "../api";
import { FormDialog } from "../components/FormDialog";
import { Loading, PageHead, useToast } from "../components/ui";
import { useSession } from "../session";
import { ChangePasswordForm } from "./Auth";

const KIND_LABEL: Record<string, string> = { excluded: "Excluded", terminated: "Terminated", pipeline_only: "Pipeline only" };

export function SettingsPage() {
  const { user, meta, can } = useSession();
  const { data, reload } = useApi<{ exclusions: ExclusionRow[] }>("/exclusions");
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  return (
    <>
      <PageHead title="Settings" />
      <div className="grid-2">
        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <h3>Your account</h3>
            </div>
            <div className="panel-body">
              <p>
                {user?.name} · {user?.email} · <b>{user?.role}</b>
              </p>
              <div className="spacer" />
              <ChangePasswordForm onDone={() => toast.ok("Password changed.")} />
            </div>
          </div>
          <div className="panel">
            <div className="panel-head">
              <h3>Document extraction</h3>
            </div>
            <div className="panel-body">
              {meta?.extraction.mode === "fixture" ? (
                <div className="banner warn" style={{ margin: 0 }}>
                  Demo mode (EXTRACTION_MODE=fixture): extraction writes placeholder values and does not read the files. Every value it writes is flagged. Turn this off before real use.
                </div>
              ) : meta?.extraction.configured ? (
                <p>
                  Reading documents with Claude (<code>{meta.extraction.model}</code>). Each value is written with the page and quote it came from, and the store goes back to
                  "AI-extracted, pending Mason review" until a reviewer marks it Verified.
                </p>
              ) : (
                <div className="banner error" style={{ margin: 0 }}>
                  No Anthropic API key is configured, so extraction cannot run. An admin sets it with <code>wrangler secret put ANTHROPIC_API_KEY</code>.
                </div>
              )}
              <p className="small muted" style={{ marginTop: 10 }}>
                Dates and urgency use {meta?.timezone} time. Today is {meta?.today}.
              </p>
            </div>
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h3>Stores kept off Locations</h3>
            {can.admin && (
              <button className="small right" onClick={() => setAdding(true)}>
                + Add
              </button>
            )}
          </div>
          <div className="panel-body small muted">These stores cannot be added to Locations and extraction will not run for them. Imports skip them.</div>
          {!data ? (
            <Loading />
          ) : (
            <table className="grid">
              <tbody>
                {data.exclusions.map((x) => (
                  <tr key={x.store_id}>
                    <td className="nowrap">
                      <b>{x.store_id}</b>
                    </td>
                    <td className="nowrap">{KIND_LABEL[x.kind]}</td>
                    <td className="wrap small">{x.note}</td>
                    {can.admin && (
                      <td>
                        <button
                          className="small danger"
                          onClick={async () => {
                            if (!confirm(`Allow ${x.store_id} on Locations again?`)) return;
                            await api.del(`/exclusions/${encodeURIComponent(x.store_id)}`).catch((e) => toast.err(e));
                            await reload();
                          }}
                        >
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
      {adding && (
        <FormDialog
          title="Keep a store off Locations"
          fields={[
            { key: "store_id", label: "Store #", required: true },
            { key: "kind", label: "Why", kind: "select", options: ["excluded", "terminated", "pipeline_only"], required: true },
            { key: "note", label: "Note (who decided, when)", kind: "textarea" },
          ]}
          onClose={() => setAdding(false)}
          onSubmit={async (v) => {
            await api.post("/exclusions", v);
            await reload();
          }}
        />
      )}
    </>
  );
}
