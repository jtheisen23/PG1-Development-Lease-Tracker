// Import from the Google Sheet, full export, and app metadata.

import { Hono } from "hono";
import {
  CLEANUP_ISSUE_TYPES,
  CLEANUP_PRIORITIES,
  CLEANUP_STATUSES,
  DOC_CATEGORIES,
  DOC_TYPES,
  EVENT_TYPES,
  LOCATION_EDITABLE_FIELDS,
  LC_FIELDS,
  PORTFOLIO_STATUSES,
  REVIEW_PENDING,
  REVIEW_VERIFIED,
  ROLE_LABELS,
} from "../../shared/constants";
import { computeCriticalDate, computeLocation } from "../../shared/computed";
import type { CriticalDateRow, LocationRow } from "../../shared/types";
import { actorName, requireAdmin } from "../auth";
import { all, audit, trackerToday } from "../db";
import type { AppBindings } from "../env";
import { bad, jsonBody } from "../http";
import { mapWorkbook, type SheetIn } from "../importer";

export const adminRoutes = new Hono<AppBindings>();

adminRoutes.get("/meta", (c) =>
  c.json({
    today: trackerToday(c.env),
    timezone: c.env.TRACKER_TIMEZONE || "America/New_York",
    doc_types: DOC_TYPES,
    doc_categories: DOC_CATEGORIES,
    issue_types: CLEANUP_ISSUE_TYPES,
    priorities: CLEANUP_PRIORITIES,
    cleanup_statuses: CLEANUP_STATUSES,
    event_types: EVENT_TYPES,
    portfolio_statuses: PORTFOLIO_STATUSES,
    review_pending: REVIEW_PENDING,
    review_verified: REVIEW_VERIFIED,
    roles: ROLE_LABELS,
    extraction: {
      mode: c.env.EXTRACTION_MODE === "fixture" ? "fixture" : "claude",
      model: c.env.EXTRACTION_MODE === "fixture" ? "fixture" : c.env.CLAUDE_MODEL || "claude-opus-5-5",
      configured: c.env.EXTRACTION_MODE === "fixture" || !!c.env.ANTHROPIC_API_KEY,
    },
  }),
);

/** Everything, for the Excel export (built in the browser). */
adminRoutes.get("/export", async (c) => {
  const today = trackerToday(c.env);
  const [locations, terms, dates, rent, docs, cleanup, tabs, rows] = await Promise.all([
    all<LocationRow>(c.env.DB, "SELECT * FROM locations ORDER BY COALESCE(sort_order, 999999), store_id"),
    all(c.env.DB, "SELECT * FROM lease_terms ORDER BY store_id, field"),
    all<CriticalDateRow>(c.env.DB, "SELECT * FROM critical_dates ORDER BY event_date"),
    all(c.env.DB, "SELECT * FROM rent_schedule ORDER BY store_id, COALESCE(period_start,''), period_label"),
    all(c.env.DB, "SELECT id, store_id, category, file_title, link, file_id, type, notes, doc_type, doc_date, execution, r2_key, uploaded_at FROM documents ORDER BY store_id, doc_date"),
    all(c.env.DB, "SELECT * FROM cleanup ORDER BY store_id, created_at"),
    all<{ tab: string; columns_json: string }>(c.env.DB, "SELECT tab, columns_json FROM sheet_tabs ORDER BY position, tab"),
    all<{ tab: string; data_json: string }>(c.env.DB, "SELECT tab, data_json FROM sheet_rows ORDER BY tab, position, id"),
  ]);
  return c.json({
    as_of: today,
    locations: locations.map((l) => ({ ...l, ...computeLocation(l, today) })),
    lease_terms: terms,
    critical_dates: dates.map((d) => computeCriticalDate(d, today)),
    rent_schedule: rent,
    documents: docs,
    cleanup,
    tabs: tabs.map((t) => ({
      tab: t.tab,
      columns: JSON.parse(t.columns_json),
      rows: rows.filter((r) => r.tab === t.tab).map((r) => JSON.parse(r.data_json)),
    })),
  });
});

/** Dry run: map the workbook and report what would be imported. */
adminRoutes.post("/import/preview", requireAdmin, async (c) => {
  const body = await jsonBody<{ sheets?: Record<string, SheetIn> }>(c);
  if (!body.sheets || typeof body.sheets !== "object") throw bad("sheets is required.");
  const mapped = mapWorkbook(body.sheets);
  const excluded = await exclusionSet(c.env.DB);
  const skippedStores = mapped.tables.locations.filter((l) => excluded.has(String(l.store_id).toLowerCase())).map((l) => String(l.store_id));
  return c.json({
    counts: Object.fromEntries(Object.entries(mapped.tables).map(([k, v]) => [k, v.length])),
    generic: mapped.generic.map((g) => ({ tab: g.tab, rows: g.rows.length, columns: g.columns })),
    sheets: mapped.sheetsUsed,
    warnings: mapped.warnings.slice(0, 200),
    redactions: mapped.redactions,
    skipped_stores: skippedStores,
    sample_locations: mapped.tables.locations.slice(0, 5),
  });
});

async function exclusionSet(db: D1Database): Promise<Set<string>> {
  const rows = await all<{ store_id: string }>(db, "SELECT store_id FROM exclusions");
  return new Set(rows.map((r) => r.store_id.toLowerCase()));
}

adminRoutes.post("/import", requireAdmin, async (c) => {
  const body = await jsonBody<{ sheets?: Record<string, SheetIn>; mode?: "replace" | "merge" }>(c);
  if (!body.sheets) throw bad("sheets is required.");
  const mode = body.mode === "merge" ? "merge" : "replace";
  const mapped = mapWorkbook(body.sheets);
  const db = c.env.DB;
  const excluded = await exclusionSet(db);
  const skipped: string[] = [];
  const t = mapped.tables;

  const locations = t.locations.filter((l) => {
    if (excluded.has(String(l.store_id).toLowerCase())) {
      skipped.push(String(l.store_id));
      return false;
    }
    return true;
  });

  const stmts: D1PreparedStatement[] = [];
  if (mode === "replace") {
    for (const table of ["locations", "lease_terms", "critical_dates", "rent_schedule", "cleanup"]) stmts.push(db.prepare(`DELETE FROM ${table}`));
    // Uploaded files are kept; only link-only rows from a previous import are replaced.
    stmts.push(db.prepare("DELETE FROM documents WHERE r2_key IS NULL"));
  }

  const locCols = ["store_id", ...LOCATION_EDITABLE_FIELDS, "review_status", ...LC_FIELDS, "sort_order", "updated_by"];
  locations.forEach((l, i) => {
    const values = locCols.map((col) => (col === "sort_order" ? i + 1 : col === "updated_by" ? "Import" : (l[col] ?? null)));
    const upsert = mode === "merge" ? ` ON CONFLICT(store_id) DO UPDATE SET ${locCols.filter((x) => x !== "store_id").map((x) => `${x} = excluded.${x}`).join(", ")}, updated_at = datetime('now')` : "";
    stmts.push(db.prepare(`INSERT INTO locations (${locCols.join(", ")}) VALUES (${locCols.map(() => "?").join(", ")})${upsert}`).bind(...values));
  });

  for (const r of t.lease_terms) {
    if (mode === "merge") stmts.push(db.prepare("DELETE FROM lease_terms WHERE store_id = ? AND field = ?").bind(r.store_id, r.field));
    stmts.push(
      db
        .prepare(`INSERT INTO lease_terms (store_id, field, value, page, quote, source_file, source_link, extracted_on, reviewed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(r.store_id, r.field ?? "(unnamed)", r.value ?? null, r.page ?? null, r.quote ?? null, r.source_file ?? null, r.source_link ?? null, r.extracted_on ?? null, r.reviewed ?? null),
    );
  }

  const seenEvents = new Set<string>();
  t.critical_dates.forEach((r, i) => {
    let id = String(r.event_id ?? "").trim() || `${r.store_id}-IMP-${i + 1}`;
    if (seenEvents.has(id)) id = `${id}-${i + 1}`;
    seenEvents.add(id);
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO critical_dates (event_id, store_id, location_name, event_type, event_date, notice_period, verification, landlord, source, action_note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, r.store_id, r.location_name ?? null, r.event_type, r.event_date ?? null, r.notice_period ?? null, r.verification ?? null, r.landlord ?? null, r.source ?? null, r.action_note ?? null),
    );
  });

  const seenRent = new Set<string>();
  t.rent_schedule.forEach((r, i) => {
    let id = String(r.rent_id ?? "").trim() || `R-${r.store_id}-IMP-${i + 1}`;
    if (seenRent.has(id)) id = `${id}-${i + 1}`;
    seenRent.add(id);
    const verified = String(r.verified ?? "").trim();
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO rent_schedule (rent_id, store_id, location_name, period_label, annual_rent, monthly_rent, source_document, page, source_note, verified)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, r.store_id, r.location_name ?? null, r.period_label ?? null, r.annual_rent ?? null, r.monthly_rent ?? null, r.source_document ?? null, r.page ?? null, r.source_note ?? null, /^y/i.test(verified) ? "Yes" : verified ? "No" : null),
    );
  });

  for (const r of t.documents) {
    if (mode === "merge") stmts.push(db.prepare("DELETE FROM documents WHERE r2_key IS NULL AND store_id = ? AND file_title = ?").bind(r.store_id, r.file_title ?? r.link ?? "(untitled)"));
    stmts.push(
      db
        .prepare(`INSERT INTO documents (store_id, category, file_title, link, file_id, type, notes, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'Import', datetime('now'))`)
        .bind(r.store_id, r.category ?? null, r.file_title ?? r.link ?? "(untitled)", r.link ?? null, r.file_id ?? null, r.type ?? null, r.notes ?? null),
    );
  }

  for (const r of t.cleanup) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO cleanup (store_id, issue_type, priority, file_title, link, detail, suggested_action, status, source, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'import', 'Import')`,
        )
        .bind(r.store_id ?? null, r.issue_type, r.priority, r.file_title ?? null, r.link ?? null, r.detail ?? null, r.suggested_action ?? null, r.status),
    );
  }

  for (const g of mapped.generic) {
    stmts.push(db.prepare("INSERT INTO sheet_tabs (tab, columns_json, position) VALUES (?, ?, 10) ON CONFLICT(tab) DO UPDATE SET columns_json = excluded.columns_json").bind(g.tab, JSON.stringify(g.columns)));
    stmts.push(db.prepare("DELETE FROM sheet_rows WHERE tab = ?").bind(g.tab));
    g.rows.forEach((row, i) => stmts.push(db.prepare("INSERT INTO sheet_rows (tab, position, data_json, updated_by) VALUES (?, ?, ?, 'Import')").bind(g.tab, i + 1, JSON.stringify(row))));
  }

  // D1 runs each batch as one transaction; chunk to stay under request limits.
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));

  const counts = {
    locations: locations.length,
    lease_terms: t.lease_terms.length,
    critical_dates: t.critical_dates.length,
    rent_schedule: t.rent_schedule.length,
    documents: t.documents.length,
    cleanup: t.cleanup.length,
    ...Object.fromEntries(mapped.generic.map((g) => [g.tab, g.rows.length])),
  };
  await audit(db, [
    { actor: actorName(c.get("user")), actor_type: "import", entity: "import", entity_id: mode, store_id: null, new_value: counts, note: `Google Sheet import (${mode})${skipped.length ? `; skipped excluded stores ${skipped.join(", ")}` : ""}${mapped.redactions ? `; ${mapped.redactions} personal ID number(s) redacted` : ""}` },
  ]);
  return c.json({ ok: true, mode, counts, skipped_stores: skipped, warnings: mapped.warnings.slice(0, 200), redactions: mapped.redactions });
});
