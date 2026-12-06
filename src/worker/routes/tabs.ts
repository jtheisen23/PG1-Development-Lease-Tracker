// Pipeline, Acquisitions and Sources: free-form tables (columns kept exactly as imported),
// plus the scope exclusions list.

import { Hono } from "hono";
import type { ExclusionRow } from "../../shared/types";
import { actorName, requireAdmin, requireEditor } from "../auth";
import { all, audit, first, nowIso, run } from "../db";
import type { AppBindings } from "../env";
import { assertNoSensitive, bad, jsonBody, notFound, str } from "../http";

export const tabRoutes = new Hono<AppBindings>();

tabRoutes.get("/", async (c) => {
  const tabs = await all<{ tab: string; columns_json: string; rows: number }>(
    c.env.DB,
    `SELECT t.tab, t.columns_json, (SELECT COUNT(*) FROM sheet_rows r WHERE r.tab = t.tab) AS rows FROM sheet_tabs t ORDER BY t.position, t.tab`,
  );
  return c.json({ tabs: tabs.map((t) => ({ tab: t.tab, columns: JSON.parse(t.columns_json), rows: t.rows })) });
});

tabRoutes.get("/:tab", async (c) => {
  const tab = c.req.param("tab");
  const meta = await first<{ columns_json: string }>(c.env.DB, "SELECT columns_json FROM sheet_tabs WHERE tab = ?", tab);
  if (!meta) throw notFound(`No tab "${tab}".`);
  const rows = await all<{ id: number; data_json: string; updated_at: string; updated_by: string | null }>(
    c.env.DB,
    "SELECT id, data_json, updated_at, updated_by FROM sheet_rows WHERE tab = ? ORDER BY position, id",
    tab,
  );
  return c.json({ tab, columns: JSON.parse(meta.columns_json), rows: rows.map((r) => ({ id: r.id, ...JSON.parse(r.data_json), _updated_at: r.updated_at, _updated_by: r.updated_by })) });
});

tabRoutes.put("/:tab/columns", requireEditor, async (c) => {
  const tab = c.req.param("tab");
  const body = await jsonBody<{ columns?: string[] }>(c);
  const cols = (body.columns ?? []).map((x) => String(x).trim()).filter(Boolean);
  if (!cols.length) throw bad("At least one column is required.");
  const exists = await first(c.env.DB, "SELECT 1 FROM sheet_tabs WHERE tab = ?", tab);
  if (!exists) throw notFound(`No tab "${tab}".`);
  await run(c.env.DB, "UPDATE sheet_tabs SET columns_json = ? WHERE tab = ?", JSON.stringify([...new Set(cols)]), tab);
  return c.json({ ok: true });
});

function cleanRow(body: Record<string, unknown>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "id" || k.startsWith("_")) continue;
    out[k] = str(v);
  }
  return out;
}

tabRoutes.post("/:tab/rows", requireEditor, async (c) => {
  const tab = c.req.param("tab");
  if (!(await first(c.env.DB, "SELECT 1 FROM sheet_tabs WHERE tab = ?", tab))) throw notFound(`No tab "${tab}".`);
  const data = cleanRow(await jsonBody(c));
  assertNoSensitive(data);
  const pos = await first<{ p: number }>(c.env.DB, "SELECT COALESCE(MAX(position), 0) + 1 AS p FROM sheet_rows WHERE tab = ?", tab);
  const res = await run(c.env.DB, "INSERT INTO sheet_rows (tab, position, data_json, updated_by) VALUES (?, ?, ?, ?)", tab, pos?.p ?? 1, JSON.stringify(data), actorName(c.get("user")));
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: `tab:${tab}`, entity_id: Number(res.meta.last_row_id), store_id: data.store_id ?? null, new_value: data, note: "Row added" }]);
  return c.json({ ok: true });
});

tabRoutes.patch("/:tab/rows/:id", requireEditor, async (c) => {
  const tab = c.req.param("tab");
  const id = Number(c.req.param("id"));
  const cur = await first<{ data_json: string }>(c.env.DB, "SELECT data_json FROM sheet_rows WHERE id = ? AND tab = ?", id, tab);
  if (!cur) throw notFound();
  const patch = cleanRow(await jsonBody(c));
  assertNoSensitive(patch);
  const before = JSON.parse(cur.data_json);
  const after = { ...before, ...patch };
  await run(c.env.DB, "UPDATE sheet_rows SET data_json = ?, updated_at = ?, updated_by = ? WHERE id = ?", JSON.stringify(after), nowIso(), actorName(c.get("user")), id);
  await audit(
    c.env.DB,
    Object.keys(patch)
      .filter((k) => (before[k] ?? null) !== (patch[k] ?? null))
      .map((k) => ({ actor: actorName(c.get("user")), actor_type: "user" as const, entity: `tab:${tab}`, entity_id: id, store_id: after.store_id ?? null, field: k, old_value: before[k], new_value: patch[k] })),
  );
  return c.json({ ok: true });
});

tabRoutes.delete("/:tab/rows/:id", requireEditor, async (c) => {
  const tab = c.req.param("tab");
  const id = Number(c.req.param("id"));
  const cur = await first<{ data_json: string }>(c.env.DB, "SELECT data_json FROM sheet_rows WHERE id = ? AND tab = ?", id, tab);
  if (!cur) throw notFound();
  await run(c.env.DB, "DELETE FROM sheet_rows WHERE id = ?", id);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: `tab:${tab}`, entity_id: id, store_id: null, old_value: cur.data_json, note: "Row deleted" }]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------------- exclusions
export const exclusionRoutes = new Hono<AppBindings>();

exclusionRoutes.get("/", async (c) => c.json({ exclusions: await all<ExclusionRow>(c.env.DB, "SELECT * FROM exclusions ORDER BY store_id") }));

exclusionRoutes.post("/", requireAdmin, async (c) => {
  const body = await jsonBody<{ store_id?: string; kind?: string; note?: string }>(c);
  const storeId = str(body.store_id);
  if (!storeId) throw bad("store_id is required.");
  if (!["excluded", "terminated", "pipeline_only"].includes(String(body.kind))) throw bad("kind must be excluded, terminated or pipeline_only.");
  await run(c.env.DB, "INSERT OR REPLACE INTO exclusions (store_id, kind, note) VALUES (?, ?, ?)", storeId, String(body.kind), str(body.note));
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "exclusions", entity_id: storeId, store_id: storeId, new_value: body.kind, note: body.note ?? null }]);
  return c.json({ ok: true });
});

exclusionRoutes.delete("/:storeId", requireAdmin, async (c) => {
  const storeId = c.req.param("storeId");
  await run(c.env.DB, "DELETE FROM exclusions WHERE store_id = ?", storeId);
  await audit(c.env.DB, [{ actor: actorName(c.get("user")), actor_type: "user", entity: "exclusions", entity_id: storeId, store_id: storeId, note: "Exclusion removed" }]);
  return c.json({ ok: true });
});
