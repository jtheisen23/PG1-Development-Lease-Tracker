// Vocabulary from "Jeremy Claude Script — PG1 Lease Tracker". Keep these values exact:
// filters, Alerts and the extraction rules depend on them.

export const REVIEW_PENDING = "AI-extracted, pending Mason review";
export const REVIEW_VERIFIED = "Verified";

export const EVENT_LEASE_EXPIRATION = "Lease Expiration";
export const EVENT_RENEWAL_NOTICE = "Renewal Notice Deadline";
/** Retired LeaseCake rows. Kept from import for reference; never created again. */
export const EVENT_LC_ONLY = "LC-only Notice Deadline (unverified)";
export const EVENT_TYPES = [EVENT_LEASE_EXPIRATION, EVENT_RENEWAL_NOTICE] as const;

/** Verification value for Critical Dates taken from a lease document. */
export const VERIFICATION_DOCUMENT = "Document (verified source)";
/** Verification value used by the original sheet for Drive-sourced dates. Treated the same. */
export const VERIFICATION_DRIVE = "Drive (verified source)";

export const EXPIRATION_GAP = "Gap - needs commencement letter";

export const DOC_TYPES = [
  "Lease",
  "Amendment",
  "Commencement Date Agreement",
  "SNDA",
  "Estoppel",
  "Guaranty",
  "LOI",
  "Lease Assignment",
  "Renewal Notice",
  "Landlord Notice",
  "Insurance Certificate",
  "CAM Reconciliation",
  "Other",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const DOC_CATEGORIES = [
  "lease",
  "amendment",
  "commencement",
  "assignment",
  "notice",
  "guaranty",
  "estoppel",
  "snda",
  "abstract",
  "draft",
  "signeddoc",
] as const;
export type DocCategory = (typeof DOC_CATEGORIES)[number];

/** Default category for each document type. */
export const DOC_TYPE_CATEGORY: Record<DocType, DocCategory> = {
  Lease: "lease",
  Amendment: "amendment",
  "Commencement Date Agreement": "commencement",
  SNDA: "snda",
  Estoppel: "estoppel",
  Guaranty: "guaranty",
  LOI: "draft",
  "Lease Assignment": "assignment",
  "Renewal Notice": "notice",
  "Landlord Notice": "notice",
  "Insurance Certificate": "signeddoc",
  "CAM Reconciliation": "signeddoc",
  Other: "signeddoc",
};

export const CLEANUP_ISSUE_TYPES = [
  "Missing commencement letter",
  "Duplicate",
  "Rename file",
  "Unclear amendment / exercise doc",
  "Confirm term / option status",
  "Mislabeled",
  "Option exercise - no landlord acknowledgment",
  "Wrong file type",
  "Wrong folder",
  "Handwritten dates - confirm",
  "Word file, no signed PDF",
  "Sensitive data",
  "Unreadable page - read PDF",
  "Conflicting documents",
  "Other",
] as const;

export const CLEANUP_PRIORITIES = ["URGENT", "High", "Medium", "Low"] as const;
export type CleanupPriority = (typeof CLEANUP_PRIORITIES)[number];
export const CLEANUP_STATUSES = ["Open", "In progress", "Done"] as const;

export const URGENCY_LEVELS = ["Critical", "Watch", "Monitor", "Longer", "Gap"] as const;
export type Urgency = (typeof URGENCY_LEVELS)[number];

/** Urgency thresholds in days (inclusive upper bounds). Passed dates count as Critical. */
export const URGENCY_CRITICAL_MAX = 60;
export const URGENCY_WATCH_MAX = 180;
export const URGENCY_MONITOR_MAX = 365;
/** Alerts and the URGENT cleanup rule look this far ahead. */
export const ALERT_WINDOW_DAYS = 180;

export const ROLES = ["admin", "reviewer", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin (everything, incl. users and import)",
  reviewer: "Reviewer (edit + mark Verified)",
  editor: "Editor (edit, upload, run extraction)",
  viewer: "Viewer (read-only)",
};

export function canEdit(role: Role): boolean {
  return role === "admin" || role === "reviewer" || role === "editor";
}
export function canVerify(role: Role): boolean {
  return role === "admin" || role === "reviewer";
}
export function isAdmin(role: Role): boolean {
  return role === "admin";
}

/** Locations columns a person may edit by hand. Formula and retired LC columns are excluded. */
export const LOCATION_EDITABLE_FIELDS = [
  "location_name",
  "state",
  "city",
  "address",
  "portfolio_status",
  "landlord",
  "sqft",
  "lease_commencement",
  "lease_expiration",
  "expiration_basis",
  "options",
  "notice_period",
  "renewal_notice_deadline",
  "base_rent_monthly",
  "base_rent_annual",
  "rent_note",
  "security_deposit",
  "data_flags",
  "lease_url",
  "lease_label",
  "amendment_url",
  "amendment_label",
  "commencement_url",
  "commencement_label",
  "drive_folder_url",
  "drive_folder_label",
] as const;
export type LocationEditableField = (typeof LOCATION_EDITABLE_FIELDS)[number];

export const LOCATION_DATE_FIELDS = ["lease_commencement", "lease_expiration", "renewal_notice_deadline"] as const;
export const LOCATION_NUMBER_FIELDS = ["sqft", "base_rent_monthly", "base_rent_annual"] as const;

/** Retired LeaseCake cross-check columns (AC–AF). Never written except by the one-time import. */
export const LC_FIELDS = ["lc_expiration", "lc_notice_deadline", "lc_rent_monthly", "lc_conflicts"] as const;

/** Preferred Lease Terms field names. Others are allowed as found. */
export const PREFERRED_TERM_FIELDS = [
  "landlord",
  "commencement",
  "expiration",
  "options",
  "notice",
  "notice_deadline",
  "rent_monthly",
  "sqft",
  "deposit",
] as const;

export const PORTFOLIO_STATUSES = ["Tracked", "Pipeline", "Off-list", "Acquisition", "Not in LeaseCake -- confirm in portfolio"];
