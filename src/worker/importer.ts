// One-time migration from the Google Sheet tracker (File > Download > Microsoft Excel).
// The browser reads the .xlsx and sends each tab as headers + rows; this module maps the
// sheet's columns onto the app's tables by header name.

import { CLEANUP_PRIORITIES, CLEANUP_STATUSES, LC_FIELDS } from "../shared/constants";
import { normalizeDate } from "../shared/dates";
import { redactSensitive } from "../shared/sensitive";

export type Cell = string | number | boolean | null | { url?: string | null; text?: string | null };
export interface SheetIn {
  headers: string[];
  rows: Cell[][];
}

export type TableKey = "locations" | "lease_terms" | "critical_dates" | "rent_schedule" | "documents" | "cleanup";

export interface Mapped {
  tables: Record<TableKey, Record<string, string | number | null>[]>;
  generic: { tab: string; columns: string[]; rows: Record<string, string | null>[] }[];
  warnings: string[];
  redactions: number;
  sheetsUsed: Record<string, string>;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const SHEET_TABLE: Record<string, TableKey | "skip"> = {
  locations: "locations",
  lease_terms: "lease_terms",
  leaseterms: "lease_terms",
  critical_dates: "critical_dates",
  criticaldates: "critical_dates",
  rent_schedule: "rent_schedule",
  rentschedule: "rent_schedule",
  documents: "documents",
  mason_cleanup: "cleanup",
  cleanup: "cleanup",
  alerts: "skip", // a live filter of Critical Dates; rebuilt by the app
};

type Kind = "text" | "date" | "number" | "link" | "skip";
type ColumnSpec = Record<string, { field: string; kind: Kind; linkLabelField?: string }>;

const LOCATION_COLUMNS: ColumnSpec = {
  store_id: { field: "store_id", kind: "text" },
  location_name: { field: "location_name", kind: "text" },
  state: { field: "state", kind: "text" },
  city: { field: "city", kind: "text" },
  address: { field: "address", kind: "text" },
  portfolio_status: { field: "portfolio_status", kind: "text" },
  landlord: { field: "landlord", kind: "text" },
  sqft: { field: "sqft", kind: "number" },
  lease_commencement: { field: "lease_commencement", kind: "date" },
  lease_expiration: { field: "lease_expiration", kind: "date" },
  expiration_basis: { field: "expiration_basis", kind: "text" },
  months_remaining: { field: "", kind: "skip" },
  options: { field: "options", kind: "text" },
  notice_period: { field: "notice_period", kind: "text" },
  renewal_notice_deadline: { field: "renewal_notice_deadline", kind: "date" },
  days_to_notice: { field: "", kind: "skip" },
  days_to_expiration: { field: "", kind: "skip" },
  urgency: { field: "", kind: "skip" },
  base_rent_monthly: { field: "base_rent_monthly", kind: "number" },
  base_rent_annual: { field: "base_rent_annual", kind: "number" },
  rent_note: { field: "rent_note", kind: "text" },
  security_deposit: { field: "security_deposit", kind: "text" },
  data_flags: { field: "data_flags", kind: "text" },
  review_status: { field: "review_status", kind: "text" },
  lease: { field: "lease_url", kind: "link", linkLabelField: "lease_label" },
  amendments: { field: "amendment_url", kind: "link", linkLabelField: "amendment_label" },
  amendment: { field: "amendment_url", kind: "link", linkLabelField: "amendment_label" },
  commencement_letter: { field: "commencement_url", kind: "link", linkLabelField: "commencement_label" },
  drive_folder: { field: "drive_folder_url", kind: "link", linkLabelField: "drive_folder_label" },
  lc_expiration: { field: "lc_expiration", kind: "text" },
  lc_notice_deadline: { field: "lc_notice_deadline", kind: "text" },
  lc_rent_monthly: { field: "lc_rent_monthly", kind: "text" },
  lc_conflicts: { field: "lc_conflicts", kind: "text" },
};

const TERM_COLUMNS: ColumnSpec = {
  store_id: { field: "store_id", kind: "text" },
  field: { field: "field", kind: "text" },
  value: { field: "value", kind: "text" },
  page: { field: "page", kind: "text" },
  quote: { field: "quote", kind: "text" },
  source_file: { field: "source_file", kind: "text" },
  source_link: { field: "source_link", kind: "link" },
  extracted_on: { field: "extracted_on", kind: "date" },
  reviewed: { field: "reviewed", kind: "text" },
};

const DATE_COLUMNS: ColumnSpec = {
  event_id: { field: "event_id", kind: "text" },
  store_id: { field: "store_id", kind: "text" },
  location_name: { field: "location_name", kind: "text" },
  event_type: { field: "event_type", kind: "text" },
  event_date: { field: "event_date", kind: "date" },
  days_until: { field: "", kind: "skip" },
  urgency: { field: "", kind: "skip" },
  notice_period: { field: "notice_period", kind: "text" },
  verification: { field: "verification", kind: "text" },
  landlord: { field: "landlord", kind: "text" },
  source: { field: "source", kind: "text" },
  action_note: { field: "action_note", kind: "text" },
};

const RENT_COLUMNS: ColumnSpec = {
  rent_id: { field: "rent_id", kind: "text" },
  store_id: { field: "store_id", kind: "text" },
  location_name: { field: "location_name", kind: "text" },
  period_label: { field: "period_label", kind: "text" },
  annual_rent: { field: "annual_rent", kind: "number" },
  monthly_rent: { field: "monthly_rent", kind: "number" },
  source_document: { field: "source_document", kind: "text" },
  page: { field: "page", kind: "text" },
  source_note: { field: "source_note", kind: "text" },
  verified: { field: "verified", kind: "text" },
};

const DOC_COLUMNS: ColumnSpec = {
  store_id: { field: "store_id", kind: "text" },
  category: { field: "category", kind: "text" },
  file_title: { field: "file_title", kind: "text" },
  link: { field: "link", kind: "link" },
  file_id: { field: "file_id", kind: "text" },
  type: { field: "type", kind: "text" },
  notes: { field: "notes", kind: "text" },
};

const CLEANUP_COLUMNS: ColumnSpec = {
  store_id: { field: "store_id", kind: "text" },
  issue_type: { field: "issue_type", kind: "text" },
  priority: { field: "priority", kind: "text" },
  file_title: { field: "file_title", kind: "text" },
  link: { field: "link", kind: "link" },
  detail: { field: "detail", kind: "text" },
  suggested_action: { field: "suggested_action", kind: "text" },
  status: { field: "status", kind: "text" },
};

const SPECS: Record<TableKey, ColumnSpec> = {
  locations: LOCATION_COLUMNS,
  lease_terms: TERM_COLUMNS,
  critical_dates: DATE_COLUMNS,
  rent_schedule: RENT_COLUMNS,
  documents: DOC_COLUMNS,
  cleanup: CLEANUP_COLUMNS,
};

/** =HYPERLINK("url","label") → { url, label } */
export function parseHyperlinkFormula(s: string): { url: string; label: string | null } | null {
  const m = /^=?\s*HYPERLINK\(\s*"([^"]+)"\s*(?:[,;]\s*"([^"]*)")?\s*\)\s*$/i.exec(s.trim());
  return m ? { url: m[1], label: m[2] ?? null } : null;
}

function cellText(c: Cell): string | null {
  if (c == null) return null;
  if (typeof c === "object") return (c.text ?? c.url ?? null) || null;
  const s = String(c).trim();
  return s === "" ? null : s;
}

export function cellLink(c: Cell): { url: string | null; label: string | null } {
  if (c == null) return { url: null, label: null };
  if (typeof c === "object") return { url: c.url ?? null, label: c.text ?? null };
  const s = String(c).trim();
  const f = parseHyperlinkFormula(s);
  if (f) return f;
  if (/^https?:\/\//i.test(s)) return { url: s, label: null };
  return { url: null, label: s || null };
}

function cellNumber(c: Cell): number | null {
  if (typeof c === "number") return Number.isFinite(c) ? c : null;
  const s = cellText(c);
  if (!s) return null;
  const n = Number(s.replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1"));
  return Number.isFinite(n) ? n : null;
}

export function mapWorkbook(sheets: Record<string, SheetIn>): Mapped {
  const out: Mapped = {
    tables: { locations: [], lease_terms: [], critical_dates: [], rent_schedule: [], documents: [], cleanup: [] },
    generic: [],
    warnings: [],
    redactions: 0,
    sheetsUsed: {},
  };
  const clean = (s: string | null): string | null => {
    if (s == null) return null;
    const r = redactSensitive(s);
    if (r.redacted) out.redactions++;
    return r.text;
  };

  for (const [sheetName, sheet] of Object.entries(sheets)) {
    const key = SHEET_TABLE[norm(sheetName)] ?? SHEET_TABLE[norm(sheetName).replace(/_/g, "")];
    if (key === "skip") {
      out.sheetsUsed[sheetName] = "skipped (rebuilt live by the app)";
      continue;
    }
    if (!key) {
      // Pipeline, Acquisitions, Sources and any other tab: keep as-is.
      const columns = sheet.headers.map((h, i) => (h ?? "").toString().trim() || `column_${i + 1}`);
      const rows = sheet.rows
        .filter((r) => r.some((c) => cellText(c) != null))
        .map((r) => Object.fromEntries(columns.map((col, i) => {
          const link = cellLink(r[i] ?? null);
          const text = link.url && link.label ? `${link.label} (${link.url})` : link.url ?? cellText(r[i] ?? null);
          return [col, clean(text)];
        })));
      out.generic.push({ tab: sheetName.trim(), columns, rows });
      out.sheetsUsed[sheetName] = `${rows.length} row(s) kept as the "${sheetName.trim()}" tab`;
      continue;
    }
    const spec = SPECS[key];
    // A header can carry a section label before a colon, e.g. "LC cross-check (retired): lc_expiration":
    // if the whole header isn't a known column, try the part after the last colon.
    const colMap = sheet.headers.map((h) => {
      const text = String(h ?? "");
      return spec[norm(text)] ?? (text.includes(":") ? spec[norm(text.slice(text.lastIndexOf(":") + 1))] : undefined) ?? null;
    });
    const unknown = sheet.headers.filter((h, i) => h && !colMap[i]).map(String);
    if (unknown.length) out.warnings.push(`${sheetName}: ignored column(s) ${unknown.map((u) => `"${u}"`).join(", ")}`);
    if (!colMap.some((c) => c?.field === "store_id") && key !== "cleanup") {
      out.warnings.push(`${sheetName}: no store_id column found; tab skipped.`);
      continue;
    }
    let count = 0;
    for (const r of sheet.rows) {
      if (!r.some((c) => cellText(c) != null)) continue;
      const rec: Record<string, string | number | null> = {};
      colMap.forEach((spec, i) => {
        if (!spec || spec.kind === "skip") return;
        const c = r[i] ?? null;
        if (spec.kind === "date") {
          const t = typeof c === "number" ? null : cellText(c);
          const d = normalizeDate(t);
          if (typeof c === "number") out.warnings.push(`${sheetName}: ${c} in ${spec.field} is a number, not a date (format the column as a date in the sheet); left blank.`);
          else if (t && !d) out.warnings.push(`${sheetName}: "${t}" in ${spec.field} is not a full date; left blank.`);
          rec[spec.field] = d;
        } else if (spec.kind === "number") {
          rec[spec.field] = cellNumber(c);
        } else if (spec.kind === "link") {
          const l = cellLink(c);
          rec[spec.field] = clean(l.url ?? (spec.linkLabelField ? null : l.label));
          if (spec.linkLabelField) rec[spec.linkLabelField] = clean(l.label);
        } else {
          rec[spec.field] = clean(cellText(c));
        }
      });
      if (key !== "cleanup" && !rec.store_id) continue;
      if (rec.store_id) rec.store_id = String(rec.store_id).trim();
      out.tables[key].push(rec);
      count++;
    }
    out.sheetsUsed[sheetName] = `${count} row(s) → ${key}`;
  }

  // Normalize controlled values.
  for (const r of out.tables.cleanup) {
    const p = String(r.priority ?? "").trim();
    r.priority = (CLEANUP_PRIORITIES as readonly string[]).find((x) => x.toLowerCase() === p.toLowerCase()) ?? "Medium";
    const s = String(r.status ?? "").trim();
    r.status = (CLEANUP_STATUSES as readonly string[]).find((x) => x.toLowerCase() === s.toLowerCase()) ?? "Open";
    if (!r.issue_type) r.issue_type = "Other";
  }
  for (const r of out.tables.critical_dates) {
    if (!r.event_type) r.event_type = "Lease Expiration";
  }
  for (const r of out.tables.locations) {
    for (const f of LC_FIELDS) if (r[f] != null) r[f] = String(r[f]);
  }
  return out;
}
