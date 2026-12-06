// Excel read (for importing the Google Sheet) and write (export), in the browser with ExcelJS.
// ExcelJS is loaded only when needed.

import type { CellValue, Workbook, Worksheet } from "exceljs";
import { isAlert } from "../shared/computed";
import type { CriticalDateView } from "../shared/types";
import { LOCATION_COLUMNS } from "./columns";

export type Cell = string | number | boolean | null | { url?: string; text?: string };
export interface SheetIn {
  headers: string[];
  rows: Cell[][];
}

async function loadExcel() {
  const mod = await import("exceljs");
  return (mod as unknown as { default?: typeof import("exceljs") }).default ?? mod;
}

const HYPERLINK = /^HYPERLINK\(\s*"([^"]+)"\s*(?:[,;]\s*"([^"]*)")?\s*\)$/i;

function richText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "richText" in v) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join("");
  return v == null ? "" : String(v);
}

export function toCell(v: CellValue): Cell {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if ("hyperlink" in v) return { url: String(v.hyperlink), text: richText(v.text) || undefined };
    if ("formula" in v || "sharedFormula" in v) {
      const f = String((v as { formula?: string }).formula ?? "");
      const result = (v as { result?: unknown }).result;
      const m = HYPERLINK.exec(f.trim());
      if (m) return { url: m[1], text: (typeof result === "string" && result) || m[2] || undefined };
      return toCell(result as CellValue);
    }
    if ("richText" in v) return richText(v);
    if ("error" in v) return null;
    return null;
  }
  return v as Cell;
}

function sheetToTable(ws: Worksheet): SheetIn | null {
  const raw: Cell[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals: Cell[] = [];
    for (let i = 1; i <= ws.columnCount; i++) vals.push(toCell(row.getCell(i).value));
    raw.push(vals);
  });
  // Header row: the first row with at least two filled cells.
  const hi = raw.findIndex((r) => r.filter((c) => c != null && c !== "").length >= 2);
  if (hi < 0) return null;
  const headers = raw[hi].map((c) => (c == null ? "" : typeof c === "object" ? (c.text ?? "") : String(c)).trim());
  let width = headers.length;
  while (width > 0 && !headers[width - 1]) width--;
  const rows = raw
    .slice(hi + 1)
    .map((r) => r.slice(0, width))
    .filter((r) => r.some((c) => c != null && c !== ""));
  return { headers: headers.slice(0, width), rows };
}

export async function readWorkbook(file: File): Promise<Record<string, SheetIn>> {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const out: Record<string, SheetIn> = {};
  wb.eachSheet((ws) => {
    const t = sheetToTable(ws);
    if (t) out[ws.name] = t;
  });
  return out;
}

// ---------------------------------------------------------------- export
interface ExportData {
  as_of: string;
  locations: Record<string, unknown>[];
  lease_terms: Record<string, unknown>[];
  critical_dates: (CriticalDateView & Record<string, unknown>)[];
  rent_schedule: Record<string, unknown>[];
  documents: Record<string, unknown>[];
  cleanup: Record<string, unknown>[];
  tabs: { tab: string; columns: string[]; rows: Record<string, unknown>[] }[];
}

const DATE_KEYS = new Set(["lease_commencement", "lease_expiration", "renewal_notice_deadline", "event_date", "period_start", "period_end", "doc_date", "extracted_on"]);
const MONEY_KEYS = new Set(["base_rent_monthly", "base_rent_annual", "annual_rent", "monthly_rent"]);

function abs(url: unknown): string | null {
  if (!url || typeof url !== "string") return null;
  return url.startsWith("/") ? `${window.location.origin}${url}` : url;
}

function value(key: string, v: unknown): CellValue {
  if (v == null || v === "") return null;
  if (DATE_KEYS.has(key) && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
  return JSON.stringify(v);
}

function addSheet(wb: Workbook, name: string, headers: string[], rows: CellValue[][], keys: string[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1, xSplit: name === "Locations" ? 1 : 0 }] });
  ws.addRow(headers);
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  keys.forEach((k, i) => {
    const col = ws.getColumn(i + 1);
    if (DATE_KEYS.has(k)) col.numFmt = "m/d/yyyy";
    if (MONEY_KEYS.has(k)) col.numFmt = '"$"#,##0.00';
    col.width = Math.min(48, Math.max(10, headers[i].length + 2, ...rows.slice(0, 200).map((r) => String(r[i] instanceof Date ? "00/00/0000" : (r[i] ?? "")).length + 2)));
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
}

function simple(wb: Workbook, name: string, keys: string[], rows: Record<string, unknown>[], links: Record<string, string> = {}) {
  addSheet(
    wb,
    name,
    keys,
    rows.map((r) =>
      keys.map((k) => {
        if (links[k]) {
          const url = abs(r[links[k]]);
          const text = r[k] == null ? null : String(r[k]);
          return url ? { text: text ?? url, hyperlink: url } : text;
        }
        return value(k, r[k]);
      }),
    ),
    keys,
  );
}

export async function exportWorkbook(data: ExportData): Promise<Blob> {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = "PG1 Lease Tracker";
  wb.created = new Date();

  const locCols = LOCATION_COLUMNS;
  addSheet(
    wb,
    "Locations",
    locCols.map((c) => c.header),
    data.locations.map((l) =>
      locCols.map((c) => {
        if (c.kind === "link") {
          const url = abs(l[c.key]);
          const label = (l[c.labelKey!] as string | null) ?? null;
          return url ? { text: label || "Open", hyperlink: url } : label;
        }
        return value(c.key, l[c.key]);
      }),
    ),
    locCols.map((c) => c.key),
  );
  simple(wb, "Lease Terms", ["store_id", "field", "value", "page", "quote", "source_file", "source_link", "extracted_on", "reviewed"], data.lease_terms);
  const dateKeys = ["event_id", "store_id", "location_name", "event_type", "event_date", "days_until", "urgency", "notice_period", "verification", "landlord", "source", "action_note", "status", "resolution_note"];
  simple(wb, "Critical Dates", dateKeys, data.critical_dates);
  simple(
    wb,
    "Alerts",
    dateKeys.slice(0, 12),
    data.critical_dates.filter((d) => isAlert(d)).sort((a, b) => (a.days_until ?? 0) - (b.days_until ?? 0)),
  );
  simple(wb, "Rent Schedule", ["rent_id", "store_id", "location_name", "period_label", "period_start", "period_end", "annual_rent", "monthly_rent", "source_document", "page", "source_note", "verified"], data.rent_schedule);
  simple(
    wb,
    "Documents",
    ["store_id", "category", "file_title", "type", "doc_type", "doc_date", "execution", "notes"],
    data.documents.map((d) => ({ ...d, _href: d.r2_key ? `/api/documents/${d.id}/file` : d.link })),
    { file_title: "_href" },
  );
  simple(wb, "Mason Cleanup", ["store_id", "issue_type", "priority", "file_title", "detail", "suggested_action", "status"], data.cleanup, { file_title: "link" });
  for (const t of data.tabs) simple(wb, t.tab.slice(0, 31), t.columns, t.rows);

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
