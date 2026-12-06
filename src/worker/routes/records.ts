// Lease Terms, Critical Dates, Rent Schedule and Mason Cleanup tabs.

import { Hono } from "hono";
import {
  canVerify,
  CLEANUP_ISSUE_TYPES,
  CLEANUP_PRIORITIES,
  CLEANUP_STATUSES,
  EVENT_LEASE_EXPIRATION,
  EVENT_LC_ONLY,
  EVENT_TYPES,
  REVIEW_VERIFIED,
  VERIFICATION_DOCUMENT,
} from "../../shared/constants";
import { computeCriticalDate, isDocumentVerified, withCleanupComputed } from "../../shared/computed";
import type { CleanupRow, CriticalDateRow, LeaseTermRow, RentRow } from "../../shared/types";
import { actorName, requireEditor, requireVerifier } from "../auth";
import { all, audit, computedByStore, first, getLocation, nowIso, run, same, trackerToday, type AuditEntry } from "../db";
import type { AppBindings } from "../env";
import { assertNoSensitive, bad, date, jsonBody, notFound, num, str } from "../http";

const MANUAL_PENDING = "Entered manually, pending review";
const EDITED_PENDING = "Edited, pending review";

function diffAudit<T extends object>(
  actor: string,
  entity: string,
  id: string | number,
  storeId: string | null,
  before: T,
  after: Partial<T>,
): AuditEntry[] {
  return (Object.keys(after) as (keyof T)[])
    .filter((k) => !same(before[k], after[k]))
    .map((k) => ({ actor, actor_type: "user" as const, entity, entity_id: id, store_id: storeId, field: String(k), old_value: before[k], new_value: after[k] }));
}

async function updateRow(db: D1Database, table: string, keyCol: string, key: string | number, changes: Record<string, unknown>) {
  const cols = Object.keys(changes);
  if (!cols.length) return;
  await run(
    db,
    `UPDATE ${table} SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE ${keyCol} = ?`,
    ...cols.map((k) => (changes[k] ?? null) as string | number | null),
    nowIso(),
    key,
  );
}

// ------------------------------------------------------------------------- Lease Terms
export const leaseTermRoutes = new Hono<AppBindings>();

leaseTermRoutes.get("/", async (c) => {
  const storeId = c.req.query("store_id");
  const rows = storeId
    ? await all<LeaseTermRow>(c.env.DB, "SELECT * FROM lease_terms WHERE store_id = ? ORDER BY field", storeId)
    : await all<LeaseTermRow>(c.env.DB, "SELECT * FROM lease_terms ORDER BY store_id, field");
  return c.json({ lease_terms: rows });
});

leaseTermRoutes.post("/", requireEditor, async (c) => {
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const storeId = str(body.store_id);
  const field = str(body.field);
  if (!storeId || !field) throw bad("store_id and field are required.");
  const user = c.get("user");
  const res = await run(
    c.env.DB,
    `INSERT INTO lease_terms (store_id, field, value, page, quote, source_file, source_link, document_id, extracted_on, reviewed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    storeId, field, str(body.value), str(body.page), str(body.quote), str(body.source_file), str(body.source_link),
    body.document_id ? Number(body.document_id) : null, trackerToday(c.env), MANUAL_PENDING,
  );
  await audit(c.env.DB, [{ actor: actorName(user), actor_type: "user", entity: "lease_terms", entity_id: Number(res.meta.last_row_id), store_id: storeId, field, new_value: str(body.value), note: "Added manually" }]);
  return c.json({ ok: true });
});

leaseTermRoutes.patch("/:id", requireEditor, async (c) => {
  const id = Number(c.req.param("id"));
  const user = c.get("user");
  const cur = await first<LeaseTermRow>(c.env.DB, "SELECT * FROM lease_terms WHERE id = ?", id);
  if (!cur) throw notFound();
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const changes: Partial<LeaseTermRow> = {};
  for (const k of ["field", "value", "page", "quote", "source_file", "source_link"] as const) {
    if (body[k] !== undefined) changes[k] = str(body[k]) as never;
  }
  const entries = diffAudit(actorName(user), "lease_terms", id, cur.store_id, cur, changes);
  if (entries.length && cur.reviewed === REVIEW_VERIFIED && !canVerify(user.role)) {
    changes.reviewed = EDITED_PENDING;
    changes.reviewed_by = null;
    changes.reviewed_at = null;
  }
  await updateRow(c.env.DB, "lease_terms", "id", id, changes);
  await audit(c.env.DB, entries);
  return c.json({ ok: true });
});

leaseTermRoutes.post("/:id/verify", requireVerifier, async (c) => {
  const id = Number(c.req.param("id"));
  const user = c.get("user");
  const cur = await first<LeaseTermRow>(c.env.DB, "SELECT * FROM lease_terms WHERE id = ?", id);
  if (!cur) throw notFound();
  await updateRow(c.env.DB, "lease_terms", "id", id, { reviewed: REVIEW_VERIFIED, reviewed_by: actorName(user), reviewed_at: nowIso() });
  await audit(c.env.DB, [{ actor: actorName(user), actor_type: "user", entity: "lease_terms", entity_id: id, store_id: cur.store_id, field: "reviewed", old_value: cur.reviewed, new_value: REVIEW_VERIFIED }]);
  return c.json({ ok: true });
});

leaseTermRoutes.delete("/:id", requireEditor, async (c) => {
  const id = Number(c.req.param("id"));
  const cur = await first<LeaseTermRow>(c.env.DB, "SELECT * FROM lease_terms WHERE id = ?", id);
  if (!cur) throw notFound();
  await run(c.env.DB, "DELETE FROM lease_terms WHERE id = ?", id);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "lease_terms", entity_id: id, store_id: cur.store_id, field: cur.field, old_value: cur.value, note: "Deleted" }]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------------- Critical Dates
export const criticalDateRoutes = new Hono<AppBindings>();

criticalDateRoutes.get("/", async (c) => {
  const today = trackerToday(c.env);
  const storeId = c.req.query("store_id");
  const rows = storeId
    ? await all<CriticalDateRow>(c.env.DB, "SELECT * FROM critical_dates WHERE store_id = ? ORDER BY event_date", storeId)
    : await all<CriticalDateRow>(c.env.DB, "SELECT * FROM critical_dates ORDER BY event_date IS NULL, event_date");
  return c.json({ as_of: today, critical_dates: rows.map((r) => computeCriticalDate(r, today)) });
});

criticalDateRoutes.post("/", requireEditor, async (c) => {
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const storeId = str(body.store_id);
  const eventType = str(body.event_type);
  if (!storeId) throw bad("store_id is required.");
  if (!eventType || !(EVENT_TYPES as readonly string[]).includes(eventType)) {
    throw bad(`event_type must be exactly "${EVENT_TYPES.join('" or "')}".`);
  }
  const eventDate = date(body.event_date, "event_date");
  if (!eventDate) throw bad("event_date is required.");
  const loc = await getLocation(c.env.DB, storeId);
  const source = str(body.source);
  const id = `${storeId}-${eventType === EVENT_LEASE_EXPIRATION ? "EXP" : "NTC"}-${eventDate}`;
  if (await first(c.env.DB, "SELECT 1 FROM critical_dates WHERE event_id = ?", id)) throw bad(`${id} already exists.`);
  await run(
    c.env.DB,
    `INSERT INTO critical_dates (event_id, store_id, location_name, event_type, event_date, notice_period, verification, landlord, source, action_note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, storeId, loc?.location_name ?? null, eventType, eventDate, str(body.notice_period),
    source ? VERIFICATION_DOCUMENT : "Unverified (no source given)", str(body.landlord) ?? loc?.landlord ?? null, source, str(body.action_note),
  );
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "critical_dates", entity_id: id, store_id: storeId, field: "event_date", new_value: eventDate, note: `${eventType} added manually` }]);
  return c.json({ ok: true, event_id: id });
});

criticalDateRoutes.patch("/:id", requireEditor, async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  const cur = await first<CriticalDateRow>(c.env.DB, "SELECT * FROM critical_dates WHERE event_id = ?", id);
  if (!cur) throw notFound();
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const changes: Partial<CriticalDateRow> = {};
  if (body.event_date !== undefined) changes.event_date = date(body.event_date, "event_date");
  for (const k of ["notice_period", "landlord", "source", "action_note", "resolution_note"] as const) {
    if (body[k] !== undefined) changes[k] = str(body[k]);
  }
  if (body.event_type !== undefined) {
    const t = str(body.event_type);
    if (t === EVENT_LC_ONLY || !t || !(EVENT_TYPES as readonly string[]).includes(t)) throw bad(`event_type must be "${EVENT_TYPES.join('" or "')}".`);
    changes.event_type = t;
  }
  if (body.status !== undefined) {
    if (body.status !== "Open" && body.status !== "Resolved") throw bad("status must be Open or Resolved.");
    changes.status = body.status;
    if (body.status === "Resolved") {
      changes.resolved_by = actorName(user);
      changes.resolved_at = nowIso();
    } else {
      changes.resolved_by = null;
      changes.resolved_at = null;
    }
  }
  // Recording the source document on an unverified row makes it verified (and eligible for Alerts).
  if (changes.source && cur.event_type !== EVENT_LC_ONLY && !isDocumentVerified(cur)) changes.verification = VERIFICATION_DOCUMENT;
  if (changes.source === null && isDocumentVerified(cur)) changes.verification = "Unverified (source removed)";
  const entries = diffAudit(actorName(user), "critical_dates", id, cur.store_id, cur, changes);
  await updateRow(c.env.DB, "critical_dates", "event_id", id, changes);
  await audit(c.env.DB, entries);
  return c.json({ ok: true });
});

criticalDateRoutes.delete("/:id", requireEditor, async (c) => {
  const id = c.req.param("id");
  const cur = await first<CriticalDateRow>(c.env.DB, "SELECT * FROM critical_dates WHERE event_id = ?", id);
  if (!cur) throw notFound();
  await run(c.env.DB, "DELETE FROM critical_dates WHERE event_id = ?", id);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "critical_dates", entity_id: id, store_id: cur.store_id, field: "event_date", old_value: cur.event_date, note: `Deleted ${cur.event_type}` }]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------------- Rent Schedule
export const rentRoutes = new Hono<AppBindings>();

rentRoutes.get("/", async (c) => {
  const storeId = c.req.query("store_id");
  const rows = storeId
    ? await all<RentRow>(c.env.DB, "SELECT * FROM rent_schedule WHERE store_id = ? ORDER BY COALESCE(period_start, ''), period_label", storeId)
    : await all<RentRow>(c.env.DB, "SELECT * FROM rent_schedule ORDER BY store_id, COALESCE(period_start, ''), period_label");
  return c.json({ rent_schedule: rows });
});

function rentValues(body: Record<string, unknown>) {
  const out: Partial<RentRow> = {};
  for (const k of ["period_label", "source_document", "page", "source_note"] as const) if (body[k] !== undefined) out[k] = str(body[k]);
  for (const k of ["period_start", "period_end"] as const) if (body[k] !== undefined) out[k] = date(body[k], k);
  for (const k of ["annual_rent", "monthly_rent"] as const) if (body[k] !== undefined) out[k] = num(body[k], k);
  return out;
}

rentRoutes.post("/", requireEditor, async (c) => {
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const storeId = str(body.store_id);
  if (!storeId) throw bad("store_id is required.");
  const v = rentValues(body);
  const loc = await getLocation(c.env.DB, storeId);
  const id = `R-${storeId}-${crypto.randomUUID().slice(0, 8)}`;
  await run(
    c.env.DB,
    `INSERT INTO rent_schedule (rent_id, store_id, location_name, period_label, period_start, period_end, annual_rent, monthly_rent, source_document, page, source_note, verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'No')`,
    id, storeId, loc?.location_name ?? null, v.period_label ?? null, v.period_start ?? null, v.period_end ?? null,
    v.annual_rent ?? null, v.monthly_rent ?? null, v.source_document ?? null, v.page ?? null, v.source_note ?? null,
  );
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "rent_schedule", entity_id: id, store_id: storeId, new_value: v, note: "Added manually" }]);
  return c.json({ ok: true, rent_id: id });
});

rentRoutes.patch("/:id", requireEditor, async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  const cur = await first<RentRow>(c.env.DB, "SELECT * FROM rent_schedule WHERE rent_id = ?", id);
  if (!cur) throw notFound();
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const changes = rentValues(body);
  if (body.verified !== undefined) {
    const v = str(body.verified) ?? "";
    if (!["", "No", "Yes"].includes(v)) throw bad("verified must be blank, No or Yes.");
    if (v === "Yes" && !canVerify(user.role)) throw bad("Only a reviewer can set verified = Yes.");
    changes.verified = v || null;
    changes.verified_by = v === "Yes" ? actorName(user) : null;
    changes.verified_at = v === "Yes" ? nowIso() : null;
  }
  const entries = diffAudit(actorName(user), "rent_schedule", id, cur.store_id, cur, changes);
  const valueChanged = entries.some((e) => !["verified", "verified_by", "verified_at"].includes(e.field ?? ""));
  if (valueChanged && cur.verified === "Yes" && changes.verified === undefined && !canVerify(user.role)) {
    changes.verified = "No";
    changes.verified_by = null;
    changes.verified_at = null;
  }
  await updateRow(c.env.DB, "rent_schedule", "rent_id", id, changes);
  await audit(c.env.DB, entries);
  return c.json({ ok: true });
});

rentRoutes.delete("/:id", requireEditor, async (c) => {
  const id = c.req.param("id");
  const cur = await first<RentRow>(c.env.DB, "SELECT * FROM rent_schedule WHERE rent_id = ?", id);
  if (!cur) throw notFound();
  await run(c.env.DB, "DELETE FROM rent_schedule WHERE rent_id = ?", id);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "rent_schedule", entity_id: id, store_id: cur.store_id, old_value: cur.period_label, note: "Deleted" }]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------------- Mason Cleanup
export const cleanupRoutes = new Hono<AppBindings>();

cleanupRoutes.get("/", async (c) => {
  const today = trackerToday(c.env);
  const storeId = c.req.query("store_id");
  const rows = storeId
    ? await all<CleanupRow>(c.env.DB, "SELECT * FROM cleanup WHERE store_id = ? ORDER BY created_at DESC", storeId)
    : await all<CleanupRow>(c.env.DB, "SELECT * FROM cleanup ORDER BY created_at DESC");
  const computed = await computedByStore(c.env.DB, today);
  return c.json({ as_of: today, cleanup: rows.map((r) => withCleanupComputed(r, r.store_id ? computed.get(r.store_id) : undefined)) });
});

function cleanupValues(body: Record<string, unknown>) {
  const out: Partial<CleanupRow> = {};
  for (const k of ["store_id", "file_title", "link", "detail", "suggested_action"] as const) if (body[k] !== undefined) out[k] = str(body[k]);
  if (body.issue_type !== undefined) {
    const t = str(body.issue_type);
    if (!t) throw bad("issue_type is required.");
    out.issue_type = t;
  }
  if (body.priority !== undefined) {
    if (!(CLEANUP_PRIORITIES as readonly string[]).includes(String(body.priority))) throw bad("priority must be URGENT, High, Medium or Low.");
    out.priority = body.priority as CleanupRow["priority"];
  }
  if (body.status !== undefined) {
    if (!(CLEANUP_STATUSES as readonly string[]).includes(String(body.status))) throw bad("status must be Open, In progress or Done.");
    out.status = body.status as CleanupRow["status"];
  }
  return out;
}

cleanupRoutes.post("/", requireEditor, async (c) => {
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const v = cleanupValues({ priority: "Medium", ...body });
  if (!v.issue_type) throw bad("issue_type is required.");
  const user = c.get("user");
  const res = await run(
    c.env.DB,
    `INSERT INTO cleanup (store_id, issue_type, priority, file_title, link, detail, suggested_action, status, source, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', 'user', ?)`,
    v.store_id ?? null, v.issue_type, v.priority ?? "Medium", v.file_title ?? null, v.link ?? null, v.detail ?? null,
    v.suggested_action ?? null, actorName(user),
  );
  await audit(c.env.DB, [{ actor: actorName(user), actor_type: "user", entity: "cleanup", entity_id: Number(res.meta.last_row_id), store_id: v.store_id ?? null, field: "issue", new_value: v.issue_type, note: v.detail }]);
  return c.json({ ok: true });
});

cleanupRoutes.patch("/:id", requireEditor, async (c) => {
  const id = Number(c.req.param("id"));
  const user = c.get("user");
  const cur = await first<CleanupRow>(c.env.DB, "SELECT * FROM cleanup WHERE id = ?", id);
  if (!cur) throw notFound();
  const body = await jsonBody<Record<string, unknown>>(c);
  assertNoSensitive(body);
  const values = cleanupValues(body);
  const entries = diffAudit(actorName(user), "cleanup", id, cur.store_id, cur, values);
  if (entries.length) await updateRow(c.env.DB, "cleanup", "id", id, { ...values, updated_by: actorName(user) });
  await audit(c.env.DB, entries);
  return c.json({ ok: true });
});

cleanupRoutes.delete("/:id", requireEditor, async (c) => {
  const id = Number(c.req.param("id"));
  const cur = await first<CleanupRow>(c.env.DB, "SELECT * FROM cleanup WHERE id = ?", id);
  if (!cur) throw notFound();
  await run(c.env.DB, "DELETE FROM cleanup WHERE id = ?", id);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "cleanup", entity_id: id, store_id: cur.store_id, old_value: cur.issue_type, note: "Deleted" }]);
  return c.json({ ok: true });
});

export const CLEANUP_TYPES = CLEANUP_ISSUE_TYPES;
