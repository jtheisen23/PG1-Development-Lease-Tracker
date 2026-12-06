import { Hono } from "hono";
import {
  canVerify,
  EVENT_LEASE_EXPIRATION,
  EVENT_RENEWAL_NOTICE,
  LOCATION_DATE_FIELDS,
  LOCATION_EDITABLE_FIELDS,
  LOCATION_NUMBER_FIELDS,
  REVIEW_PENDING,
  REVIEW_VERIFIED,
} from "../../shared/constants";
import { computeCriticalDate, computeLocation, withCleanupComputed, withLocationComputed } from "../../shared/computed";
import type {
  AuditRow,
  CleanupRow,
  CriticalDateRow,
  DocumentRow,
  ExtractionRunRow,
  LeaseTermRow,
  LocationRow,
  RentRow,
} from "../../shared/types";
import { actorName, requireAdmin, requireEditor, requireVerifier } from "../auth";
import { all, audit, getExclusion, getLocation, nowIso, run, same, trackerToday, type AuditEntry } from "../db";
import type { AppBindings } from "../env";
import { assertNoSensitive, bad, date, HttpError, jsonBody, notFound, num, str } from "../http";

export const REVIEW_EDITED = "Edited, pending Mason review";

export const locationRoutes = new Hono<AppBindings>();

locationRoutes.get("/", async (c) => {
  const today = trackerToday(c.env);
  const rows = await all<LocationRow>(c.env.DB, "SELECT * FROM locations ORDER BY COALESCE(sort_order, 999999), store_id");
  const cleanup = await all<{ store_id: string; n: number }>(
    c.env.DB,
    "SELECT store_id, COUNT(*) AS n FROM cleanup WHERE status != 'Done' GROUP BY store_id",
  );
  const docs = await all<{ store_id: string; n: number }>(c.env.DB, "SELECT store_id, COUNT(*) AS n FROM documents GROUP BY store_id");
  const openCleanup = new Map(cleanup.map((r) => [r.store_id, r.n]));
  const docCount = new Map(docs.map((r) => [r.store_id, r.n]));
  return c.json({
    as_of: today,
    locations: rows.map((r) => ({
      ...withLocationComputed(r, today),
      open_cleanup: openCleanup.get(r.store_id) ?? 0,
      document_count: docCount.get(r.store_id) ?? 0,
    })),
  });
});

locationRoutes.get("/:storeId", async (c) => {
  const storeId = c.req.param("storeId");
  const today = trackerToday(c.env);
  const loc = await getLocation(c.env.DB, storeId);
  const [terms, dates, rent, docs, cleanup, runs, history] = await Promise.all([
    all<LeaseTermRow>(c.env.DB, "SELECT * FROM lease_terms WHERE store_id = ? ORDER BY field", storeId),
    all<CriticalDateRow>(c.env.DB, "SELECT * FROM critical_dates WHERE store_id = ? ORDER BY event_date", storeId),
    all<RentRow>(c.env.DB, "SELECT * FROM rent_schedule WHERE store_id = ? ORDER BY COALESCE(period_start, ''), period_label", storeId),
    all<DocumentRow>(
      c.env.DB,
      `SELECT id, store_id, category, file_title, link, file_id, type, notes, doc_type, doc_date, execution, is_draft,
              original_filename, r2_key, size_bytes, content_type, extraction_status, extraction_error, extraction_model,
              extracted_at, uploaded_by, uploaded_at, created_at, updated_at
         FROM documents WHERE store_id = ? ORDER BY COALESCE(doc_date, uploaded_at, created_at) DESC`,
      storeId,
    ),
    all<CleanupRow>(c.env.DB, "SELECT * FROM cleanup WHERE store_id = ? ORDER BY status = 'Done', created_at DESC", storeId),
    all<ExtractionRunRow>(c.env.DB, "SELECT * FROM extraction_runs WHERE store_id = ? ORDER BY id DESC LIMIT 20", storeId),
    all<AuditRow>(c.env.DB, "SELECT * FROM audit_log WHERE store_id = ? ORDER BY id DESC LIMIT 300", storeId),
  ]);
  if (!loc && !docs.length && !dates.length) throw notFound(`No store ${storeId} in the tracker.`);
  const computed = loc ? computeLocation(loc, today) : undefined;
  return c.json({
    as_of: today,
    location: loc ? { ...loc, ...computed } : null,
    exclusion: await getExclusion(c.env.DB, storeId),
    lease_terms: terms,
    critical_dates: dates.map((d) => computeCriticalDate(d, today)),
    rent_schedule: rent,
    documents: docs,
    cleanup: cleanup.map((r) => withCleanupComputed(r, computed)),
    runs,
    history,
  });
});

function coerceLocationField(field: string, value: unknown): string | number | null {
  if ((LOCATION_DATE_FIELDS as readonly string[]).includes(field)) return date(value, field);
  if ((LOCATION_NUMBER_FIELDS as readonly string[]).includes(field)) return num(value, field);
  return str(value);
}

locationRoutes.post("/", requireEditor, async (c) => {
  const body = await jsonBody<Record<string, unknown>>(c);
  const storeId = str(body.store_id);
  if (!storeId) throw bad("store_id is required.");
  const exclusion = await getExclusion(c.env.DB, storeId);
  if (exclusion) {
    throw new HttpError(
      409,
      exclusion.kind === "pipeline_only"
        ? `${storeId}: ${exclusion.note}. Add it on the Pipeline tab instead.`
        : `${storeId} is excluded from Locations (${exclusion.note ?? exclusion.kind}).`,
    );
  }
  if (await getLocation(c.env.DB, storeId)) throw new HttpError(409, `${storeId} already exists.`);
  assertNoSensitive(body);
  const values: Record<string, string | number | null> = {};
  for (const f of LOCATION_EDITABLE_FIELDS) if (body[f] !== undefined) values[f] = coerceLocationField(f, body[f]);
  const user = c.get("user");
  const cols = ["store_id", ...Object.keys(values), "updated_by"];
  await run(
    c.env.DB,
    `INSERT INTO locations (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    storeId,
    ...Object.values(values),
    actorName(user),
  );
  await audit(c.env.DB, [
    { actor: actorName(user), actor_type: "user", entity: "locations", entity_id: storeId, store_id: storeId, note: "Store added", new_value: values },
  ]);
  return c.json({ ok: true });
});

locationRoutes.patch("/:storeId", requireEditor, async (c) => {
  const storeId = c.req.param("storeId");
  const user = c.get("user");
  const cur = await getLocation(c.env.DB, storeId);
  if (!cur) throw notFound(`No store ${storeId}.`);
  const body = await jsonBody<Record<string, unknown>>(c);
  for (const k of Object.keys(body)) {
    if (!(LOCATION_EDITABLE_FIELDS as readonly string[]).includes(k)) {
      throw bad(`"${k}" cannot be edited here${k.startsWith("lc_") ? " (retired LeaseCake column)" : ["months_remaining", "days_to_notice", "days_to_expiration", "urgency"].includes(k) ? " (calculated automatically)" : ""}.`);
    }
  }
  assertNoSensitive(body);
  const changes: Record<string, string | number | null> = {};
  const entries: AuditEntry[] = [];
  for (const [k, v] of Object.entries(body)) {
    const value = coerceLocationField(k, v);
    if (same(cur[k as keyof LocationRow], value)) continue;
    changes[k] = value;
    entries.push({ actor: actorName(user), actor_type: "user", entity: "locations", entity_id: storeId, store_id: storeId, field: k, old_value: cur[k as keyof LocationRow], new_value: value });
  }
  if (!Object.keys(changes).length) return c.json({ ok: true, changed: 0 });
  // A non-reviewer edit to a verified row sends it back for review.
  const dataChange = Object.keys(changes).some((k) => k !== "data_flags");
  if (dataChange && cur.review_status === REVIEW_VERIFIED && !canVerify(user.role)) {
    changes.review_status = REVIEW_EDITED;
    entries.push({ actor: actorName(user), actor_type: "user", entity: "locations", entity_id: storeId, store_id: storeId, field: "review_status", old_value: cur.review_status, new_value: REVIEW_EDITED });
  }
  const cols = Object.keys(changes);
  await run(
    c.env.DB,
    `UPDATE locations SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE store_id = ?`,
    ...cols.map((k) => changes[k]),
    nowIso(),
    actorName(user),
    storeId,
  );
  await audit(c.env.DB, entries);
  const synced = await syncCriticalDates(c.env.DB, { ...cur, ...changes } as LocationRow, changes, actorName(user));
  return c.json({ ok: true, changed: cols.length, critical_dates: synced });
});

/**
 * Keep Critical Dates (which feeds Alerts) in step with a manual edit of the expiration or notice
 * deadline on Locations. An open row for the event is moved to the new date; if there is none, an
 * unverified row is added (it shows on Alerts once a source document is recorded on it).
 */
async function syncCriticalDates(db: D1Database, loc: LocationRow, changes: Record<string, unknown>, actor: string): Promise<string[]> {
  const notes: string[] = [];
  const pairs = [
    ["lease_expiration", EVENT_LEASE_EXPIRATION, "EXP"],
    ["renewal_notice_deadline", EVENT_RENEWAL_NOTICE, "NTC"],
  ] as const;
  for (const [field, eventType, code] of pairs) {
    if (!(field in changes)) continue;
    const value = (changes[field] as string | null) ?? null;
    const open = await all<CriticalDateRow>(db, "SELECT * FROM critical_dates WHERE store_id = ? AND event_type = ? AND status = 'Open'", loc.store_id, eventType);
    const entries: AuditEntry[] = [];
    if (open.length) {
      for (const row of open) {
        if (same(row.event_date, value)) continue;
        await run(db, "UPDATE critical_dates SET event_date = ?, updated_at = ? WHERE event_id = ?", value, nowIso(), row.event_id);
        entries.push({ actor, actor_type: "user", entity: "critical_dates", entity_id: row.event_id, store_id: loc.store_id, field: "event_date", old_value: row.event_date, new_value: value, note: `Follows the ${field} edit on Locations` });
        notes.push(`${eventType} row ${row.event_id} moved to ${value ?? "blank"}.`);
      }
    } else if (value) {
      const id = `${loc.store_id}-${code}-${value}`;
      await run(
        db,
        `INSERT OR IGNORE INTO critical_dates (event_id, store_id, location_name, event_type, event_date, notice_period, verification, landlord, source, action_note)
         VALUES (?, ?, ?, ?, ?, ?, 'Unverified (entered on Locations, no source yet)', ?, NULL, ?)`,
        id, loc.store_id, loc.location_name, eventType, value, loc.notice_period, loc.landlord, `Entered on Locations by ${actor}. Add the source document to show it on Alerts.`,
      );
      entries.push({ actor, actor_type: "user", entity: "critical_dates", entity_id: id, store_id: loc.store_id, field: "event_date", new_value: value, note: "Added from a Locations edit (unverified)" });
      notes.push(`${eventType} row added as unverified: record its source document on Critical Dates so it appears on Alerts.`);
    }
    await audit(db, entries);
  }
  return notes;
}

/** Mason's sign-off: marks the row Verified (and optionally every pending Lease Terms row). */
locationRoutes.post("/:storeId/verify", requireVerifier, async (c) => {
  const storeId = c.req.param("storeId");
  const user = c.get("user");
  const cur = await getLocation(c.env.DB, storeId);
  if (!cur) throw notFound(`No store ${storeId}.`);
  const body = await jsonBody<{ include_lease_terms?: boolean }>(c).catch(() => ({ include_lease_terms: false }));
  const when = nowIso();
  await run(
    c.env.DB,
    "UPDATE locations SET review_status = ?, verified_by = ?, verified_at = ?, updated_at = ?, updated_by = ? WHERE store_id = ?",
    REVIEW_VERIFIED, actorName(user), when, when, actorName(user), storeId,
  );
  let terms = 0;
  if (body.include_lease_terms) {
    const res = await run(
      c.env.DB,
      "UPDATE lease_terms SET reviewed = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE store_id = ? AND COALESCE(reviewed, '') != ?",
      REVIEW_VERIFIED, actorName(user), when, when, storeId, REVIEW_VERIFIED,
    );
    terms = res.meta.changes ?? 0;
  }
  await audit(c.env.DB, [
    { actor: actorName(user), actor_type: "user", entity: "locations", entity_id: storeId, store_id: storeId, field: "review_status", old_value: cur.review_status, new_value: REVIEW_VERIFIED, note: terms ? `Also verified ${terms} lease term(s)` : undefined },
  ]);
  return c.json({ ok: true, lease_terms_verified: terms });
});

locationRoutes.post("/:storeId/needs-review", requireVerifier, async (c) => {
  const storeId = c.req.param("storeId");
  const user = c.get("user");
  const cur = await getLocation(c.env.DB, storeId);
  if (!cur) throw notFound(`No store ${storeId}.`);
  await run(c.env.DB, "UPDATE locations SET review_status = ?, updated_at = ?, updated_by = ? WHERE store_id = ?", REVIEW_EDITED, nowIso(), actorName(user), storeId);
  await audit(c.env.DB, [
    { actor: actorName(user), actor_type: "user", entity: "locations", entity_id: storeId, store_id: storeId, field: "review_status", old_value: cur.review_status, new_value: REVIEW_EDITED },
  ]);
  return c.json({ ok: true });
});

locationRoutes.delete("/:storeId", requireAdmin, async (c) => {
  const storeId = c.req.param("storeId");
  const user = c.get("user");
  if (!(await getLocation(c.env.DB, storeId))) throw notFound(`No store ${storeId}.`);
  await c.env.DB.batch(
    ["locations", "lease_terms", "critical_dates", "rent_schedule"].map((t) =>
      c.env.DB.prepare(`DELETE FROM ${t} WHERE store_id = ?`).bind(storeId),
    ),
  );
  await audit(c.env.DB, [
    { actor: actorName(user), actor_type: "user", entity: "locations", entity_id: storeId, store_id: storeId, note: "Store removed from Locations (documents and cleanup rows kept)" },
  ]);
  return c.json({ ok: true });
});

export { REVIEW_PENDING };
