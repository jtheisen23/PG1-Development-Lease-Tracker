// File naming convention: "<store #> - <DocType> - <YYYY-MM-DD>.pdf", using the date signed.

import { DOC_TYPES, type DocType } from "./constants";
import { isIsoDate } from "./dates";

export function standardFileName(storeId: string, docType: string, date: string, ext: string): string {
  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "pdf";
  return `${storeId} - ${docType} - ${date}.${cleanExt}`;
}

export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]{1,6})$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

const CONVENTION = /^(.+?)\s*-\s*(.+?)\s*-\s*(\d{4}-\d{2}-\d{2})\.([A-Za-z0-9]+)$/;

export function parseStandardFileName(
  name: string,
): { storeId: string; docType: DocType; date: string; ext: string } | null {
  const m = CONVENTION.exec(name.trim());
  if (!m) return null;
  const docType = DOC_TYPES.find((t) => t.toLowerCase() === m[2].toLowerCase());
  if (!docType || !isIsoDate(m[3])) return null;
  return { storeId: m[1], docType, date: m[3], ext: m[4].toLowerCase() };
}

export function followsConvention(name: string, storeId: string): boolean {
  const p = parseStandardFileName(name);
  return !!p && p.storeId.toLowerCase() === storeId.toLowerCase();
}

/** "pdf" / "docx" / MIME-ish label for the Documents.type column. */
export function fileTypeLabel(name: string, contentType?: string | null): string {
  const ext = fileExtension(name);
  if (ext) return ext;
  if (contentType?.includes("pdf")) return "pdf";
  if (contentType?.includes("wordprocessingml")) return "docx";
  return contentType ?? "";
}

export function isWordFile(name: string): boolean {
  const ext = fileExtension(name);
  return ext === "docx" || ext === "doc";
}
