// Thin helpers over D1. Everything here only uses prepare/bind/all/first/run/batch, so the
// tests can run the same code against an in-memory SQLite database.

import { DEFAULT_TIMEZONE, todayIn } from "../shared/dates";
import { computeLocation } from "../shared/computed";
import type { LocationComputed, LocationRow } from "../shared/types";

export type Db = D1Database;
type Param = string | number | null;

export async function all<T>(db: Db, sql: string, ...params: Param[]): Promise<T[]> {
  const res = await db.prepare(sql).bind(...params).all<T>();
  return res.results ?? [];
}

export async function first<T>(db: Db, sql: string, ...params: Param[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

export async function run(db: Db, sql: string, ...params: Param[]): Promise<D1Result> {
  return db.prepare(sql).bind(...params).run();
}

export function nowIso(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export function trackerToday(env: { TRACKER_TIMEZONE?: string }): string {
  return todayIn(env.TRACKER_TIMEZONE || DEFAULT_TIMEZONE);
}

export interface AuditEntry {
  actor: string | null;
  actor_type: "user" | "ai" | "import" | "system";
  entity: string;
  entity_id: string | number | null;
  store_id: string | null;
  field?: string | null;
  old_value?: unknown;
  new_value?: unknown;
  note?: string | null;
  run_id?: number | null;
}

function auditText(v: unknown): string | null {
  if (v == null) return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}

export async function audit(db: Db, entries: AuditEntry[]): Promise<void> {
  if (!entries.length) return;
  const stmts = entries.map((e) =>
    db
      .prepare(
        `INSERT INTO audit_log (actor, actor_type, entity, entity_id, store_id, field, old_value, new_value, note, run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        e.actor,
        e.actor_type,
        e.entity,
        e.entity_id == null ? null : String(e.entity_id),
        e.store_id,
        e.field ?? null,
        auditText(e.old_value),
        auditText(e.new_value),
        e.note ?? null,
        e.run_id ?? null,
      ),
  );
  // D1 batches are limited in size; chunk to be safe.
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

export async function getLocation(db: Db, storeId: string): Promise<LocationRow | null> {
  return first<LocationRow>(db, "SELECT * FROM locations WHERE store_id = ?", storeId);
}

/** Computed values (days, urgency) for every store, keyed by store_id. */
export async function computedByStore(db: Db, today: string): Promise<Map<string, LocationComputed>> {
  const rows = await all<LocationRow>(db, "SELECT * FROM locations");
  return new Map(rows.map((r) => [r.store_id, computeLocation(r, today)]));
}

export async function getExclusion(
  db: Db,
  storeId: string,
): Promise<{ store_id: string; kind: string; note: string | null } | null> {
  return first(db, "SELECT * FROM exclusions WHERE store_id = ? COLLATE NOCASE", storeId.trim());
}

/** Comparable text for "did this value change?" checks. */
export function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v == null || v === "" ? null : typeof v === "number" ? Number(v.toFixed(4)) : String(v).trim());
  return norm(a) === norm(b);
}
