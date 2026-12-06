// The sheet's formula columns, re-implemented. These run on every read so they are always
// current for "today" in the tracker time zone.

import {
  ALERT_WINDOW_DAYS,
  EVENT_LC_ONLY,
  EVENT_LEASE_EXPIRATION,
  EVENT_RENEWAL_NOTICE,
  URGENCY_CRITICAL_MAX,
  URGENCY_MONITOR_MAX,
  URGENCY_WATCH_MAX,
  type CleanupPriority,
  type Urgency,
} from "./constants";
import { daysBetween, isIsoDate, monthsBetween } from "./dates";
import type {
  CleanupRow,
  CleanupView,
  CriticalDateRow,
  CriticalDateView,
  LocationComputed,
  LocationRow,
  LocationView,
} from "./types";

/** Critical ≤60 days (including passed), Watch 61–180, Monitor 181–365, Longer >365, Gap = no date. */
export function urgencyForDays(days: number | null): Urgency {
  if (days == null) return "Gap";
  if (days <= URGENCY_CRITICAL_MAX) return "Critical";
  if (days <= URGENCY_WATCH_MAX) return "Watch";
  if (days <= URGENCY_MONITOR_MAX) return "Monitor";
  return "Longer";
}

function daysTo(date: string | null | undefined, today: string): number | null {
  return date && isIsoDate(date) ? daysBetween(today, date) : null;
}

export function computeLocation(row: LocationRow, today: string): LocationComputed {
  const days_to_notice = daysTo(row.renewal_notice_deadline, today);
  const days_to_expiration = daysTo(row.lease_expiration, today);
  const months_remaining =
    row.lease_expiration && isIsoDate(row.lease_expiration) ? monthsBetween(today, row.lease_expiration) : null;
  return {
    months_remaining,
    days_to_notice,
    days_to_expiration,
    urgency: urgencyForDays(nearestDays(days_to_notice, days_to_expiration)),
  };
}

/** The date that drives urgency: whichever of notice deadline / expiration comes first. */
export function nearestDays(...days: (number | null)[]): number | null {
  const known = days.filter((d): d is number => d != null);
  return known.length ? Math.min(...known) : null;
}

export function withLocationComputed(row: LocationRow, today: string): LocationView {
  return { ...row, ...computeLocation(row, today) };
}

export function computeCriticalDate(row: CriticalDateRow, today: string): CriticalDateView {
  const days_until = daysTo(row.event_date, today);
  return { ...row, days_until, urgency: urgencyForDays(days_until) };
}

/** True for rows that came from lease documents (not the retired LeaseCake cross-check). */
export function isDocumentVerified(row: Pick<CriticalDateRow, "verification" | "event_type">): boolean {
  if (row.event_type === EVENT_LC_ONLY) return false;
  const v = (row.verification ?? "").toLowerCase();
  if (v.startsWith("lc") || v.includes("leasecake") || v.includes("unverified")) return false;
  return v.includes("verified source") || v.includes("drive") || v.includes("document");
}

/**
 * Alerts: document-verified Renewal Notice Deadline and Lease Expiration events with
 * days_until ≤ 180, including passed ones that are still open.
 */
export function isAlert(row: CriticalDateView): boolean {
  return (
    (row.event_type === EVENT_RENEWAL_NOTICE || row.event_type === EVENT_LEASE_EXPIRATION) &&
    row.status !== "Resolved" &&
    isDocumentVerified(row) &&
    row.days_until != null &&
    row.days_until <= ALERT_WINDOW_DAYS
  );
}

export type AlertBucket = "Passed" | "Critical" | "Watch";
export function alertBucket(days: number): AlertBucket {
  if (days < 0) return "Passed";
  if (days <= URGENCY_CRITICAL_MAX) return "Critical";
  return "Watch";
}

/** A store is "within 180 days" when its notice deadline or expiration is ≤180 days away or passed. */
export function storeWithinAlertWindow(loc: LocationComputed | undefined): boolean {
  if (!loc) return false;
  const d = nearestDays(loc.days_to_notice, loc.days_to_expiration);
  return d != null && d <= ALERT_WINDOW_DAYS;
}

/** Cleanup priority rule: URGENT if the store's deadline/expiration is within 180 days or passed. */
export function effectivePriority(
  priority: CleanupPriority,
  status: CleanupRow["status"],
  loc: LocationComputed | undefined,
): CleanupPriority {
  if (priority === "URGENT") return "URGENT";
  if (status !== "Done" && storeWithinAlertWindow(loc)) return "URGENT";
  return priority;
}

export function withCleanupComputed(row: CleanupRow, loc: LocationComputed | undefined): CleanupView {
  return { ...row, effective_priority: effectivePriority(row.priority, row.status, loc) };
}

export const URGENCY_ORDER: Record<Urgency, number> = { Critical: 0, Watch: 1, Monitor: 2, Longer: 3, Gap: 4 };
export const PRIORITY_ORDER: Record<CleanupPriority, number> = { URGENT: 0, High: 1, Medium: 2, Low: 3 };
