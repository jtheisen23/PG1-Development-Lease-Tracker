// Alerts (live filter of Critical Dates), the monthly review briefing, and the audit trail.

import { Hono } from "hono";
import {
  EVENT_LC_ONLY,
  EVENT_LEASE_EXPIRATION,
  EVENT_RENEWAL_NOTICE,
  REVIEW_VERIFIED,
} from "../../shared/constants";
import {
  alertBucket,
  computeCriticalDate,
  computeLocation,
  isAlert,
  isDocumentVerified,
  PRIORITY_ORDER,
  withCleanupComputed,
} from "../../shared/computed";
import { formatDate } from "../../shared/dates";
import type {
  AuditRow,
  CleanupRow,
  CleanupView,
  CriticalDateRow,
  CriticalDateView,
  DocumentRow,
  ExtractionRunRow,
  LocationRow,
} from "../../shared/types";
import { all, trackerToday } from "../db";
import type { AppBindings } from "../env";
import { intParam } from "../http";

export const reportRoutes = new Hono<AppBindings>();

interface Snapshot {
  today: string;
  locations: LocationRow[];
  dates: CriticalDateView[];
  cleanup: CleanupView[];
}

async function snapshot(env: AppBindings["Bindings"]): Promise<Snapshot> {
  const today = trackerToday(env);
  const [locations, dates, cleanup] = await Promise.all([
    all<LocationRow>(env.DB, "SELECT * FROM locations"),
    all<CriticalDateRow>(env.DB, "SELECT * FROM critical_dates"),
    all<CleanupRow>(env.DB, "SELECT * FROM cleanup WHERE status != 'Done'"),
  ]);
  const comp = new Map(locations.map((l) => [l.store_id, computeLocation(l, today)]));
  return {
    today,
    locations,
    dates: dates.map((d) => computeCriticalDate(d, today)),
    cleanup: cleanup.map((r) => withCleanupComputed(r, r.store_id ? comp.get(r.store_id) : undefined)),
  };
}

function alertList(s: Snapshot) {
  const names = new Map(s.locations.map((l) => [l.store_id, l.location_name]));
  return s.dates
    .filter(isAlert)
    .sort((a, b) => (a.days_until ?? 0) - (b.days_until ?? 0))
    .map((d) => ({ ...d, location_name: d.location_name || names.get(d.store_id) || null, bucket: alertBucket(d.days_until!) }));
}

reportRoutes.get("/alerts", async (c) => {
  const s = await snapshot(c.env);
  const today = s.today;
  const locViews = s.locations.map((l) => ({ ...l, ...computeLocation(l, today) }));
  const counts: Record<string, number> = { Critical: 0, Watch: 0, Monitor: 0, Longer: 0, Gap: 0 };
  for (const l of locViews) counts[l.urgency]++;
  return c.json({
    as_of: today,
    timezone: c.env.TRACKER_TIMEZONE || "America/New_York",
    alerts: alertList(s),
    gaps: locViews
      .filter((l) => l.urgency === "Gap")
      .map((l) => ({ store_id: l.store_id, location_name: l.location_name, expiration_basis: l.expiration_basis, review_status: l.review_status })),
    urgency_counts: counts,
    pending_review: locViews.filter((l) => l.review_status && l.review_status !== REVIEW_VERIFIED).length,
    store_count: locViews.length,
    cleanup_open: s.cleanup.length,
    cleanup_urgent: s.cleanup
      .filter((r) => r.effective_priority === "URGENT")
      .sort((a, b) => (a.store_id ?? "").localeCompare(b.store_id ?? "")),
  });
});

reportRoutes.get("/monthly-review", async (c) => {
  const s = await snapshot(c.env);
  const alerts = alertList(s);
  const [docs, runs] = await Promise.all([
    all<DocumentRow>(c.env.DB, "SELECT id, store_id, file_title, uploaded_at, extraction_status, r2_key FROM documents"),
    all<ExtractionRunRow>(c.env.DB, "SELECT store_id, MAX(finished_at) AS finished_at FROM extraction_runs WHERE status = 'done' GROUP BY store_id"),
  ]);
  const lastRun = new Map(runs.map((r) => [r.store_id, r.finished_at]));

  const gaps = s.locations
    .filter((l) => !l.lease_expiration || !l.renewal_notice_deadline)
    .map((l) => {
      const since = lastRun.get(l.store_id);
      const newFiles = docs
        .filter((d) => d.store_id === l.store_id && d.r2_key && (d.extraction_status !== "done" || (since && (d.uploaded_at ?? "") > since)))
        .map((d) => ({ id: d.id, file_title: d.file_title, uploaded_at: d.uploaded_at, extraction_status: d.extraction_status }));
      return {
        store_id: l.store_id,
        location_name: l.location_name,
        missing: [!l.lease_expiration && "expiration", !l.renewal_notice_deadline && "notice deadline"].filter(Boolean),
        expiration_basis: l.expiration_basis,
        last_extraction: since ?? null,
        new_files: newFiles,
      };
    });

  const cleanup = s.cleanup
    .filter((r) => r.effective_priority === "URGENT" || r.effective_priority === "High")
    .sort((a, b) => PRIORITY_ORDER[a.effective_priority] - PRIORITY_ORDER[b.effective_priority] || (a.store_id ?? "").localeCompare(b.store_id ?? ""));

  const checks = consistencyChecks(s);
  const passed = alerts.filter((a) => a.bucket === "Passed");
  const critical = alerts.filter((a) => a.bucket === "Critical");
  const watch = alerts.filter((a) => a.bucket === "Watch");
  return c.json({
    as_of: s.today,
    passed,
    critical,
    watch,
    gaps,
    cleanup,
    checks,
    markdown: briefingMarkdown(s.today, { passed, critical, watch }, gaps, cleanup, checks),
  });
});

function consistencyChecks(s: Snapshot): string[] {
  const out: string[] = [];
  const storeIds = new Set(s.locations.map((l) => l.store_id));
  for (const l of s.locations) {
    if (l.lease_expiration && l.renewal_notice_deadline && l.renewal_notice_deadline > l.lease_expiration) {
      out.push(`${l.store_id}: notice deadline ${formatDate(l.renewal_notice_deadline)} is after expiration ${formatDate(l.lease_expiration)}.`);
    }
    if (l.lease_commencement && l.lease_expiration && l.lease_commencement >= l.lease_expiration) {
      out.push(`${l.store_id}: commencement ${formatDate(l.lease_commencement)} is not before expiration ${formatDate(l.lease_expiration)}.`);
    }
    for (const [eventType, value] of [
      [EVENT_LEASE_EXPIRATION, l.lease_expiration],
      [EVENT_RENEWAL_NOTICE, l.renewal_notice_deadline],
    ] as const) {
      if (!value) continue;
      const rows = s.dates.filter((d) => d.store_id === l.store_id && d.event_type === eventType && isDocumentVerified(d));
      const open = rows.filter((d) => d.status === "Open");
      if (!rows.length) out.push(`${l.store_id}: Locations has a ${eventType} (${formatDate(value)}) but Critical Dates has no verified row, so Alerts cannot show it.`);
      else if (open.length && !open.some((d) => d.event_date === value)) {
        out.push(`${l.store_id}: ${eventType} is ${formatDate(value)} on Locations but ${open.map((d) => formatDate(d.event_date)).join(", ")} on Critical Dates.`);
      }
    }
    if (l.lease_expiration && !l.expiration_basis) out.push(`${l.store_id}: expiration is filled but expiration_basis is blank.`);
  }
  const orphan = [...new Set(s.dates.filter((d) => !storeIds.has(d.store_id)).map((d) => d.store_id))];
  if (orphan.length) out.push(`Critical Dates rows for stores not on Locations: ${orphan.join(", ")}.`);
  const lcOpen = s.dates.filter((d) => d.event_type === EVENT_LC_ONLY).length;
  if (lcOpen) out.push(`${lcOpen} retired "LC-only Notice Deadline (unverified)" row(s) remain for reference; they are excluded from Alerts.`);
  return out;
}

type AlertItem = ReturnType<typeof alertList>[number];

function briefingMarkdown(
  today: string,
  a: { passed: AlertItem[]; critical: AlertItem[]; watch: AlertItem[] },
  gaps: { store_id: string; location_name: string | null; missing: unknown[]; new_files: { file_title: string }[] }[],
  cleanup: CleanupView[],
  checks: string[],
): string {
  const line = (d: AlertItem) =>
    `- **${d.store_id}** ${d.location_name ?? ""}: ${d.event_type} ${formatDate(d.event_date)} (${d.days_until! < 0 ? `${-d.days_until!} days ago` : `${d.days_until} days`})${d.action_note ? `. ${d.action_note}` : ""}`;
  const section = (title: string, items: AlertItem[]) => [`### ${title} (${items.length})`, items.length ? items.map(line).join("\n") : "- None", ""];
  const withFiles = gaps.filter((g) => g.new_files.length);
  return [
    `## PG1 lease tracker: monthly review, ${formatDate(today)}`,
    "",
    ...section("Passed and unresolved", a.passed),
    ...section("Critical: next 60 days", a.critical),
    ...section("Watch: 61 to 180 days", a.watch),
    `### Stores missing an expiration or notice deadline (${gaps.length})`,
    gaps.length ? gaps.map((g) => `- ${g.store_id} ${g.location_name ?? ""}: missing ${g.missing.join(" and ")}${g.new_files.length ? `; new file(s) to extract: ${g.new_files.map((f) => f.file_title).join(", ")}` : ""}`).join("\n") : "- None",
    withFiles.length ? `\n${withFiles.length} of these have new files: run extraction for them.` : "",
    "",
    `### Open URGENT and High cleanup items (${cleanup.length})`,
    cleanup.length ? cleanup.map((r) => `- [${r.effective_priority}] ${r.store_id ?? "-"}: ${r.issue_type}${r.detail ? `. ${r.detail}` : ""}`).join("\n") : "- None",
    "",
    `### Data checks (${checks.length})`,
    checks.length ? checks.map((c) => `- ${c}`).join("\n") : "- No problems found",
  ].join("\n");
}

reportRoutes.get("/audit", async (c) => {
  const storeId = c.req.query("store_id");
  const limit = Math.min(intParam(c.req.query("limit"), 200), 1000);
  const rows = storeId
    ? await all<AuditRow>(c.env.DB, "SELECT * FROM audit_log WHERE store_id = ? ORDER BY id DESC LIMIT ?", storeId, limit)
    : await all<AuditRow>(c.env.DB, "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", limit);
  return c.json({ audit: rows });
});
