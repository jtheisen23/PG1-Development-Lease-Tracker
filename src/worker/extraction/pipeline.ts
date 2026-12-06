// Extraction run lifecycle: create → extract each document → reconcile + apply → report.
// The steps are plain functions so they can run inside a Cloudflare Workflow (production) or
// directly in tests.

import { DOC_TYPE_CATEGORY, LC_FIELDS, type DocType } from "../../shared/constants";
import { isIsoDate } from "../../shared/dates";
import { fileExtension, followsConvention, standardFileName } from "../../shared/naming";
import { redactDeep } from "../../shared/sensitive";
import type { DocumentRow, ExtractionRunRow, LocationRow, RunReport } from "../../shared/types";
import { all, audit, first, getExclusion, getLocation, nowIso, run, trackerToday } from "../db";
import type { Env } from "../env";
import { applyReconciliation } from "./apply";
import { makeExtractor, PermanentExtractionError, type Extractor } from "./extractor";
import type { DocumentExtraction } from "./schemas";

export function extractableKind(doc: Pick<DocumentRow, "file_title" | "original_filename" | "content_type">): "pdf" | "docx" | null {
  const ext = fileExtension(doc.original_filename || doc.file_title);
  if (ext === "pdf" || doc.content_type === "application/pdf") return "pdf";
  if (ext === "docx") return "docx";
  return null;
}

export async function createRun(
  env: Env,
  opts: { storeId: string; documentIds?: number[]; force?: boolean; actor: string },
): Promise<ExtractionRunRow> {
  const storeId = opts.storeId.trim();
  const exclusion = await getExclusion(env.DB, storeId);
  if (exclusion) {
    throw new Error(
      exclusion.kind === "pipeline_only"
        ? `${storeId}: ${exclusion.note ?? "pipeline only"}. Extraction only runs for stores on the Locations tab.`
        : `${storeId} is excluded from the tracker (${exclusion.note ?? exclusion.kind}).`,
    );
  }
  const docs = await all<DocumentRow>(env.DB, "SELECT * FROM documents WHERE store_id = ? AND r2_key IS NOT NULL", storeId);
  if (!docs.some((d) => extractableKind(d))) {
    throw new Error(`No uploaded PDF or Word files for ${storeId}. Upload the lease documents first.`);
  }
  const active = await first<{ id: number }>(
    env.DB,
    "SELECT id FROM extraction_runs WHERE store_id = ? AND status IN ('queued','running') AND created_at > datetime('now', '-30 minutes')",
    storeId,
  );
  if (active) throw new Error(`An extraction for ${storeId} is already running (run #${active.id}).`);

  const res = await run(
    env.DB,
    `INSERT INTO extraction_runs (store_id, status, step, trigger_document_ids, force_reextract, model, created_by)
     VALUES (?, 'queued', 'queued', ?, ?, ?, ?)`,
    storeId,
    JSON.stringify(opts.documentIds ?? []),
    opts.force ? 1 : 0,
    env.EXTRACTION_MODE === "fixture" ? "fixture" : env.CLAUDE_MODEL || "claude-opus-5-5",
    opts.actor,
  );
  const runId = Number(res.meta.last_row_id);
  const instance = await env.EXTRACTION.create({ id: `run-${runId}-${Date.now()}`, params: { runId } });
  await run(env.DB, "UPDATE extraction_runs SET workflow_id = ? WHERE id = ?", instance.id, runId);
  return (await first<ExtractionRunRow>(env.DB, "SELECT * FROM extraction_runs WHERE id = ?", runId))!;
}

async function getRun(env: Env, runId: number): Promise<ExtractionRunRow> {
  const r = await first<ExtractionRunRow>(env.DB, "SELECT * FROM extraction_runs WHERE id = ?", runId);
  if (!r) throw new PermanentExtractionError(`Extraction run ${runId} not found`);
  return r;
}

async function addUsage(env: Env, runId: number, usage: { input_tokens: number; output_tokens: number }) {
  await run(
    env.DB,
    "UPDATE extraction_runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ? WHERE id = ?",
    usage.input_tokens,
    usage.output_tokens,
    runId,
  );
}

/** Step 1: decide which documents need reading. Returns their ids. */
export async function prepareRun(env: Env, runId: number): Promise<number[]> {
  const r = await getRun(env, runId);
  await run(env.DB, "UPDATE extraction_runs SET status = 'running', step = 'reading documents', started_at = ? WHERE id = ?", nowIso(), runId);
  const triggers: number[] = JSON.parse(r.trigger_document_ids || "[]");
  const docs = await all<DocumentRow>(env.DB, "SELECT * FROM documents WHERE store_id = ? AND r2_key IS NOT NULL ORDER BY id", r.store_id);
  const todo = docs.filter((d) => {
    if (!extractableKind(d)) return false;
    if (d.extraction_status !== "done") return true;
    return !!r.force_reextract && (triggers.length === 0 || triggers.includes(d.id));
  });
  for (const d of todo) await run(env.DB, "UPDATE documents SET extraction_status = 'queued' WHERE id = ?", d.id);
  return todo.map((d) => d.id);
}

/** Step 2 (per document): read one file with Claude and store the findings on the document row. */
export async function extractDocumentStep(env: Env, runId: number, documentId: number, extractor?: Extractor): Promise<{ ok: boolean; error?: string }> {
  const doc = await first<DocumentRow>(env.DB, "SELECT * FROM documents WHERE id = ?", documentId);
  if (!doc || !doc.r2_key) return { ok: false, error: "Document not found" };
  const r = await getRun(env, runId);
  await run(env.DB, "UPDATE documents SET extraction_status = 'running', extraction_error = NULL WHERE id = ?", documentId);
  await run(env.DB, "UPDATE extraction_runs SET step = ? WHERE id = ?", `reading ${doc.file_title}`, runId);
  try {
    const kind = extractableKind(doc);
    if (!kind) throw new PermanentExtractionError("Only PDF and .docx files can be read.");
    const obj = await env.FILES.get(doc.r2_key);
    if (!obj) throw new PermanentExtractionError("The uploaded file is missing from storage.");
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const ex = extractor ?? makeExtractor(env);
    const { result, usage } = await ex.extractDocument({ storeId: doc.store_id, fileTitle: doc.file_title, kind, bytes });
    await addUsage(env, runId, usage);
    const { value: clean } = redactDeep(result);
    await saveDocumentExtraction(env, doc, clean, ex.model, r.created_by ?? "AI");
    return { ok: true };
  } catch (err) {
    if (err instanceof PermanentExtractionError) {
      await markDocumentError(env, documentId, err.message);
      return { ok: false, error: err.message };
    }
    throw err; // transient: let the workflow retry the step
  }
}

export async function markDocumentError(env: Env, documentId: number, message: string): Promise<void> {
  await run(env.DB, "UPDATE documents SET extraction_status = 'error', extraction_error = ?, updated_at = ? WHERE id = ?", message.slice(0, 2000), nowIso(), documentId);
}

async function saveDocumentExtraction(env: Env, doc: DocumentRow, x: DocumentExtraction, model: string, _actor: string) {
  const docType = x.document.doc_type as DocType;
  const docDate = doc.doc_date || (x.document.document_date && isIsoDate(x.document.document_date) ? x.document.document_date : null);
  const category = doc.category || (x.document.is_draft ? "draft" : DOC_TYPE_CATEGORY[docType] ?? "signeddoc");
  const notes = doc.notes || x.document.summary;
  let title = doc.file_title;
  // Apply the naming convention once type and signing date are known.
  if (docDate && docType !== "Other" && !followsConvention(doc.file_title, doc.store_id)) {
    title = standardFileName(doc.store_id, docType, docDate, fileExtension(doc.original_filename || doc.file_title) || "pdf");
  }
  await run(
    env.DB,
    `UPDATE documents SET extraction_status = 'done', extraction_json = ?, extraction_model = ?, extracted_at = ?, extraction_error = NULL,
       doc_type = COALESCE(doc_type, ?), doc_date = ?, category = ?, execution = ?, is_draft = ?, notes = ?, file_title = ?, updated_at = ?
     WHERE id = ?`,
    JSON.stringify(x), model, nowIso(), docType, docDate, category, x.document.execution, x.document.is_draft ? 1 : 0, notes, title, nowIso(), doc.id,
  );
  const entries = [];
  if (title !== doc.file_title) {
    entries.push({ actor: `Claude (${model})`, actor_type: "ai" as const, entity: "documents", entity_id: doc.id, store_id: doc.store_id, field: "file_title", old_value: doc.file_title, new_value: title, note: "Renamed to naming convention" });
  }
  entries.push({ actor: `Claude (${model})`, actor_type: "ai" as const, entity: "documents", entity_id: doc.id, store_id: doc.store_id, field: "extraction", old_value: null, new_value: `${x.findings.length} findings, ${x.rent_schedule.length} rent periods`, note: x.document.title });
  await audit(env.DB, entries);
}

/** Step 3: combine all of the store's document findings and write the tracker. */
export async function reconcileStep(env: Env, runId: number, extractor?: Extractor): Promise<RunReport> {
  const r = await getRun(env, runId);
  await run(env.DB, "UPDATE extraction_runs SET step = 'reconciling and writing the tracker' WHERE id = ?", runId);
  const docs = await all<DocumentRow>(env.DB, "SELECT * FROM documents WHERE store_id = ? ORDER BY COALESCE(doc_date, ''), id", r.store_id);
  const extracted = docs.filter((d) => d.extraction_status === "done" && d.extraction_json);
  const extractions = new Map<number, DocumentExtraction>(extracted.map((d) => [d.id, JSON.parse(d.extraction_json!)]));
  const today = trackerToday(env);
  const ex = extractor ?? makeExtractor(env);
  const actor = `Claude (${ex.model})`;

  const docReport = docs
    .filter((d) => d.r2_key)
    .map((d) => ({ id: d.id, file_title: d.file_title, status: d.extraction_status, note: d.extraction_error ?? undefined }));

  if (!extracted.length) {
    const report: RunReport = {
      fields_updated: [], left_blank: [], cleanup_added: [], mason_should_confirm: [], kept_existing: [], conflicts: [],
      documents: docReport, review_status_changed: false,
      summary: "No document could be read, so the tracker was not changed. See the document errors.",
    };
    await finishRun(env, runId, report);
    return report;
  }

  const location = await getLocation(env.DB, r.store_id);
  const currentRow = location ? stripForPrompt(location) : null;
  const input = {
    store_id: r.store_id,
    current_tracker_row: currentRow,
    documents: docs
      .filter((d) => d.r2_key || d.link)
      .map((d) => ({
        id: d.id,
        file_title: d.file_title,
        file_type: fileExtension(d.original_filename || d.file_title),
        doc_type: d.doc_type,
        doc_date: d.doc_date,
        category: d.category,
        execution: d.execution,
        is_draft: !!d.is_draft,
        readable: extractions.has(d.id),
        extraction: extractions.get(d.id),
      })),
  };
  const { result, usage } = await ex.reconcile(input, today);
  await addUsage(env, runId, usage);
  const report = await applyReconciliation(
    { db: env.DB, storeId: r.store_id, runId, today, actor, documents: docs, extractions, isFixture: ex.isFixture },
    result,
  );
  report.documents = docReport;
  await finishRun(env, runId, report);
  return report;
}

function stripForPrompt(row: LocationRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if ((LC_FIELDS as readonly string[]).includes(k)) continue; // retired LeaseCake columns are never a source
    if (["created_at", "updated_at", "updated_by", "sort_order", "verified_by", "verified_at"].includes(k)) continue;
    if (v != null && v !== "") out[k] = v;
  }
  return out;
}

async function finishRun(env: Env, runId: number, report: RunReport) {
  await run(
    env.DB,
    "UPDATE extraction_runs SET status = 'done', step = 'done', report_json = ?, finished_at = ? WHERE id = ?",
    JSON.stringify(report),
    nowIso(),
    runId,
  );
}

export async function failRun(env: Env, runId: number, message: string): Promise<void> {
  await run(
    env.DB,
    "UPDATE extraction_runs SET status = 'error', error = ?, finished_at = ? WHERE id = ?",
    message.slice(0, 4000),
    nowIso(),
    runId,
  );
  await run(
    env.DB,
    `UPDATE documents SET extraction_status = 'error', extraction_error = COALESCE(extraction_error, ?)
     WHERE extraction_status IN ('queued','running') AND store_id = (SELECT store_id FROM extraction_runs WHERE id = ?)`,
    "Run failed before this document was read",
    runId,
  );
}
