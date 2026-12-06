import { Hono } from "hono";
import { DOC_CATEGORIES, DOC_TYPE_CATEGORY, DOC_TYPES, type DocType } from "../../shared/constants";
import { fileExtension, fileTypeLabel, standardFileName } from "../../shared/naming";
import type { DocumentRow, ExtractionRunRow } from "../../shared/types";
import { actorName, requireAdmin, requireEditor } from "../auth";
import { all, audit, first, getExclusion, nowIso, run, same } from "../db";
import type { AppBindings } from "../env";
import { createRun, extractableKind } from "../extraction/pipeline";
import { assertNoSensitive, bad, date, HttpError, jsonBody, notFound, str } from "../http";

const MAX_UPLOAD_BYTES = 95 * 1024 * 1024;
const LIST_COLUMNS = `id, store_id, category, file_title, link, file_id, type, notes, doc_type, doc_date, execution, is_draft,
  original_filename, r2_key, size_bytes, content_type, extraction_status, extraction_error, extraction_model, extracted_at,
  uploaded_by, uploaded_at, created_at, updated_at`;

export const documentRoutes = new Hono<AppBindings>();

documentRoutes.get("/", async (c) => {
  const storeId = c.req.query("store_id");
  const rows = storeId
    ? await all<DocumentRow>(c.env.DB, `SELECT ${LIST_COLUMNS} FROM documents WHERE store_id = ? ORDER BY COALESCE(doc_date, uploaded_at) DESC`, storeId)
    : await all<DocumentRow>(c.env.DB, `SELECT ${LIST_COLUMNS} FROM documents ORDER BY store_id, COALESCE(doc_date, uploaded_at) DESC`);
  return c.json({ documents: rows });
});

documentRoutes.get("/:id", async (c) => {
  const doc = await first<DocumentRow>(c.env.DB, "SELECT * FROM documents WHERE id = ?", Number(c.req.param("id")));
  if (!doc) throw notFound();
  return c.json({ document: { ...doc, extraction: doc.extraction_json ? JSON.parse(doc.extraction_json) : null, extraction_json: undefined } });
});

documentRoutes.get("/:id/file", async (c) => {
  const doc = await first<DocumentRow>(c.env.DB, "SELECT * FROM documents WHERE id = ?", Number(c.req.param("id")));
  if (!doc) throw notFound();
  if (!doc.r2_key) {
    if (doc.link) return c.redirect(doc.link);
    throw notFound("This document has no uploaded file.");
  }
  const obj = await c.env.FILES.get(doc.r2_key);
  if (!obj) throw notFound("File missing from storage.");
  const safeName = doc.file_title.replace(/["\\\r\n]/g, "_");
  return new Response(obj.body, {
    headers: {
      "Content-Type": doc.content_type || "application/octet-stream",
      "Content-Disposition": `${c.req.query("download") ? "attachment" : "inline"}; filename="${safeName}"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/**
 * Upload one or more files for a store (multipart form). Fields: store_id, doc_type, doc_date,
 * is_draft, notes, link, extract ("1" to start an extraction run), files (one or more).
 */
documentRoutes.post("/", requireEditor, async (c) => {
  const form = await c.req.formData();
  const user = c.get("user");
  const storeId = str(form.get("store_id"));
  if (!storeId) throw bad("store_id is required.");
  const exclusion = await getExclusion(c.env.DB, storeId);
  if (exclusion && exclusion.kind !== "pipeline_only") {
    throw new HttpError(409, `${storeId} is excluded from the tracker (${exclusion.note ?? exclusion.kind}).`);
  }
  const docTypeRaw = str(form.get("doc_type"));
  const docType = docTypeRaw && (DOC_TYPES as readonly string[]).includes(docTypeRaw) ? (docTypeRaw as DocType) : null;
  const docDate = date(form.get("doc_date"), "doc_date");
  const isDraft = form.get("is_draft") === "1" || form.get("is_draft") === "true";
  const notes = str(form.get("notes"));
  const link = str(form.get("link"));
  assertNoSensitive({ notes, link });
  const files = form.getAll("files").filter((f): f is File => typeof f !== "string");
  if (!files.length && !link) throw bad("Attach at least one file (or give a link).");

  const created: number[] = [];
  const now = nowIso();
  // Same name and size already on file for this store: upload anyway, but say so.
  const duplicates: string[] = [];
  for (const file of files) {
    const dup = await first<{ file_title: string }>(
      c.env.DB,
      "SELECT file_title FROM documents WHERE store_id = ? AND original_filename = ? AND size_bytes = ?",
      storeId, file.name, file.size,
    );
    if (dup) duplicates.push(`${file.name} (already on file as ${dup.file_title})`);
  }
  if (!files.length && link) {
    const title = str(form.get("file_title")) ?? link;
    const res = await run(
      c.env.DB,
      `INSERT INTO documents (store_id, category, file_title, link, type, notes, doc_type, doc_date, is_draft, uploaded_by, uploaded_at)
       VALUES (?, ?, ?, ?, 'link', ?, ?, ?, ?, ?, ?)`,
      storeId, isDraft ? "draft" : docType ? DOC_TYPE_CATEGORY[docType] : null, title, link, notes, docType, docDate, isDraft ? 1 : 0, actorName(user), now,
    );
    created.push(Number(res.meta.last_row_id));
  }
  for (const file of files) {
    if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `${file.name} is larger than 95 MB.`);
    const ext = fileExtension(file.name);
    const key = `stores/${storeId}/${crypto.randomUUID()}/${file.name.replace(/[^\w.\- ]+/g, "_")}`;
    await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" } });
    // Name per convention when type and signing date are known; otherwise keep the uploaded name.
    const title = docType && docDate && files.length === 1 ? standardFileName(storeId, docType, docDate, ext || "pdf") : file.name;
    const res = await run(
      c.env.DB,
      `INSERT INTO documents (store_id, category, file_title, link, type, notes, doc_type, doc_date, is_draft, original_filename,
         r2_key, size_bytes, content_type, uploaded_by, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      storeId, isDraft ? "draft" : docType && files.length === 1 ? DOC_TYPE_CATEGORY[docType] : null, title, link,
      fileTypeLabel(file.name, file.type), notes, files.length === 1 ? docType : null, files.length === 1 ? docDate : null,
      isDraft ? 1 : 0, file.name, key, file.size, file.type || null, actorName(user), now,
    );
    created.push(Number(res.meta.last_row_id));
  }
  await audit(
    c.env.DB,
    created.map((id) => ({ actor: actorName(user), actor_type: "user" as const, entity: "documents", entity_id: id, store_id: storeId, note: "Uploaded" })),
  );

  let runRow: ExtractionRunRow | null = null;
  let runError: string | null = null;
  if (form.get("extract") === "1" && exclusion?.kind !== "pipeline_only") {
    const extractable = (await all<DocumentRow>(c.env.DB, `SELECT ${LIST_COLUMNS} FROM documents WHERE id IN (${created.map(() => "?").join(",")})`, ...created)).filter(
      (d) => extractableKind(d),
    );
    if (extractable.length) {
      try {
        runRow = await createRun(c.env, { storeId, documentIds: extractable.map((d) => d.id), actor: actorName(user) });
      } catch (err) {
        runError = (err as Error).message;
      }
    }
  }
  return c.json({ ok: true, document_ids: created, run: runRow, run_error: runError, duplicates });
});

documentRoutes.patch("/:id", requireEditor, async (c) => {
  const id = Number(c.req.param("id"));
  const user = c.get("user");
  const cur = await first<DocumentRow>(c.env.DB, `SELECT ${LIST_COLUMNS} FROM documents WHERE id = ?`, id);
  if (!cur) throw notFound();
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const changes: Record<string, string | number | null> = {};
  for (const k of ["file_title", "notes", "link", "file_id", "execution"] as const) if (body[k] !== undefined) changes[k] = str(body[k]);
  if (body.category !== undefined) {
    const v = str(body.category);
    if (v && !(DOC_CATEGORIES as readonly string[]).includes(v)) throw bad(`category must be one of: ${DOC_CATEGORIES.join(", ")}`);
    changes.category = v;
  }
  if (body.doc_type !== undefined) {
    const v = str(body.doc_type);
    if (v && !(DOC_TYPES as readonly string[]).includes(v)) throw bad("Unknown document type.");
    changes.doc_type = v;
  }
  if (body.doc_date !== undefined) changes.doc_date = date(body.doc_date, "doc_date");
  if (body.is_draft !== undefined) changes.is_draft = body.is_draft ? 1 : 0;
  if (body.store_id !== undefined) {
    // "Wrong folder" fix: move the document to another store.
    const target = str(body.store_id);
    if (!target) throw bad("store_id cannot be blank.");
    const ex = await getExclusion(c.env.DB, target);
    if (ex && ex.kind !== "pipeline_only") throw new HttpError(409, `${target} is excluded from the tracker.`);
    changes.store_id = target;
  }
  if (changes.file_title === null) throw bad("file_title cannot be blank.");
  const entries = Object.entries(changes)
    .filter(([k, v]) => !same(cur[k as keyof DocumentRow], v))
    .map(([k, v]) => ({ actor: actorName(user), actor_type: "user" as const, entity: "documents", entity_id: id, store_id: cur.store_id, field: k, old_value: cur[k as keyof DocumentRow], new_value: v }));
  if (!entries.length) return c.json({ ok: true });
  const cols = entries.map((e) => e.field);
  await run(c.env.DB, `UPDATE documents SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...cols.map((k) => changes[k]), nowIso(), id);
  await audit(c.env.DB, entries);
  return c.json({ ok: true });
});

documentRoutes.delete("/:id", requireAdmin, async (c) => {
  const id = Number(c.req.param("id"));
  const doc = await first<DocumentRow>(c.env.DB, `SELECT ${LIST_COLUMNS} FROM documents WHERE id = ?`, id);
  if (!doc) throw notFound();
  if (doc.r2_key) await c.env.FILES.delete(doc.r2_key);
  await run(c.env.DB, "DELETE FROM documents WHERE id = ?", id);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "documents", entity_id: id, store_id: doc.store_id, old_value: doc.file_title, note: "Deleted" }]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------------- extraction runs
export const extractionRoutes = new Hono<AppBindings>();

extractionRoutes.get("/status", (c) =>
  c.json({
    mode: c.env.EXTRACTION_MODE === "fixture" ? "fixture" : "claude",
    model: c.env.EXTRACTION_MODE === "fixture" ? "fixture" : c.env.CLAUDE_MODEL || "claude-opus-5-5",
    configured: c.env.EXTRACTION_MODE === "fixture" || !!c.env.ANTHROPIC_API_KEY,
  }),
);

extractionRoutes.post("/runs", requireEditor, async (c) => {
  const body = await jsonBody<{ store_id?: string; document_ids?: number[]; force?: boolean }>(c);
  const storeId = str(body.store_id);
  if (!storeId) throw bad("store_id is required.");
  try {
    const runRow = await createRun(c.env, {
      storeId,
      documentIds: Array.isArray(body.document_ids) ? body.document_ids.map(Number) : undefined,
      force: !!body.force,
      actor: actorName(c.get("user")),
    });
    return c.json({ ok: true, run: runRow });
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
});

extractionRoutes.get("/runs", async (c) => {
  const storeId = c.req.query("store_id");
  const rows = storeId
    ? await all<ExtractionRunRow>(c.env.DB, "SELECT * FROM extraction_runs WHERE store_id = ? ORDER BY id DESC LIMIT 50", storeId)
    : await all<ExtractionRunRow>(c.env.DB, "SELECT * FROM extraction_runs ORDER BY id DESC LIMIT 100");
  return c.json({ runs: rows });
});

extractionRoutes.get("/runs/:id", async (c) => {
  const row = await first<ExtractionRunRow>(c.env.DB, "SELECT * FROM extraction_runs WHERE id = ?", Number(c.req.param("id")));
  if (!row) throw notFound();
  return c.json({ run: { ...row, report: row.report_json ? JSON.parse(row.report_json) : null } });
});
