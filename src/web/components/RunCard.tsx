import { useEffect, useState } from "react";
import type { ExtractionRunRow, RunReport } from "../../shared/types";
import { api } from "../api";
import { fmtStamp, StatusChip } from "./ui";

type Run = ExtractionRunRow & { report?: RunReport | null };


/** One extraction run. Polls while it is queued or running, then shows what changed. */
export function RunCard({ run: initial, onFinished, defaultOpen }: { run: Run; onFinished?: () => void; defaultOpen?: boolean }) {
  const [run, setRun] = useState<Run>(initial);
  const [open, setOpen] = useState(!!defaultOpen);
  const active = run.status === "queued" || run.status === "running";

  useEffect(() => {
    setRun((r) => (initial.id !== r.id || initial.status !== r.status ? initial : r));
  }, [initial]);

  useEffect(() => {
    if (!active && run.report !== undefined) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api.get<{ run: Run }>(`/extraction/runs/${run.id}`);
        if (stop) return;
        setRun(r.run);
        if (r.run.status === "done" || r.run.status === "error") {
          if (active) {
            setOpen(true);
            onFinished?.();
          }
          return;
        }
      } catch {
        /* keep polling */
      }
      if (!stop) setTimeout(tick, 3000);
    };
    const t = setTimeout(tick, active ? 1500 : 0);
    return () => {
      stop = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.id, active]);

  const rep = run.report;
  const step = run.status === "queued" ? "Waiting to start" : run.step ? run.step[0].toUpperCase() + run.step.slice(1) : "";
  return (
    <div className="run">
      <h4>
        <span>Run #{run.id}</span>
        <StatusChip value={run.status} />
        <span className="muted small">
          {fmtStamp(run.created_at)} · {run.created_by}
          {run.model && ` · ${run.model}`}
          {run.input_tokens > 0 && ` · ${Math.round(run.input_tokens / 1000)}k in / ${Math.round(run.output_tokens / 1000)}k out tokens`}
        </span>
        {(rep || run.error) && (
          <button className="link small right" onClick={() => setOpen(!open)}>
            {open ? "Hide details" : "Show details"}
          </button>
        )}
      </h4>
      {active && (
        <>
          <div className="small muted" style={{ marginTop: 4 }}>
            {step || "Working"}… Long leases can take several minutes. You can leave this page; the run continues.
          </div>
          <div className="progress">
            <div />
          </div>
        </>
      )}
      {run.status === "error" && run.error && <div className="banner error" style={{ marginTop: 8, marginBottom: 0 }}>{run.error}</div>}
      {rep && <div style={{ marginTop: 6 }}>{rep.summary}</div>}
      {open && rep && <ReportDetail rep={rep} />}
    </div>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div style={{ marginTop: 8 }}>
      <b className="small">{title}</b>
      <ul className="small">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

function ReportDetail({ rep }: { rep: RunReport }) {
  return (
    <div>
      <List title="Fields updated" items={rep.fields_updated} />
      <List title="Left blank, and why" items={rep.left_blank.map((b) => `${b.field}: ${b.reason}`)} />
      <List title="Added to Mason Cleanup" items={rep.cleanup_added.map((c) => `[${c.priority}] ${c.issue_type}${c.detail ? `: ${c.detail}` : ""}`)} />
      <List title="Mason should confirm" items={rep.mason_should_confirm} />
      <List title="Conflicts" items={rep.conflicts} />
      <List title="Kept existing values" items={rep.kept_existing} />
      <List title="Documents" items={rep.documents.map((d) => `${d.file_title}: ${d.status}${d.note ? ` (${d.note})` : ""}`)} />
      {rep.review_status_changed && <div className="small muted" style={{ marginTop: 8 }}>Review status set back to "AI-extracted, pending Mason review".</div>}
    </div>
  );
}
