import type { Context } from "hono";
import { normalizeDate } from "../shared/dates";
import { scanSensitive } from "../shared/sensitive";
import type { AppBindings } from "./env";

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500,
    message: string,
  ) {
    super(message);
  }
}

export const bad = (msg: string) => new HttpError(400, msg);
export const notFound = (what = "Not found") => new HttpError(404, what);

export async function jsonBody<T = Record<string, unknown>>(c: Context<AppBindings>): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw bad("Request body must be JSON.");
  }
}

/** Reject manual input containing SSNs or other personal ID numbers (script rule). */
export function assertNoSensitive(values: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(values)) {
    if (typeof v !== "string") continue;
    const scan = scanSensitive(v);
    if (scan.found) {
      throw new HttpError(
        422,
        `"${k}" looks like it contains a ${scan.kinds.join(" / ")}. Personal ID numbers must never be copied into the tracker. ` +
          `If a file contains them, add a Mason Cleanup row with issue type "Sensitive data" instead.`,
      );
    }
  }
}

export function str(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** "$12,345.67" → 12345.67. Returns null for blanks; throws on junk when strict. */
export function num(v: unknown, field = "value", strict = true): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v).replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (cleaned === "") return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) {
    if (strict) throw bad(`${field} must be a number.`);
    return null;
  }
  return n;
}

export function date(v: unknown, field = "date"): string | null {
  if (v == null || v === "") return null;
  const d = normalizeDate(v);
  if (!d) throw bad(`${field} must be a full date (YYYY-MM-DD).`);
  return d;
}

export function intParam(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
