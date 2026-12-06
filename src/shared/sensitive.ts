// "Never copy Social Security numbers, driver's license numbers, or other personal ID numbers."
// Every string written to the tracker passes through these checks: the AI pipeline redacts and
// logs a "Sensitive data" cleanup row; manual edits are rejected with an explanation.

const SSN_DASHED = /\b(?!000|666|9\d\d)\d{3}[-‐–—. ](?!00)\d{2}[-‐–—. ](?!0000)\d{4}\b/g;
const ID_KEYWORD =
  /\b(?:ssn|s\.s\.n\.?|soc(?:ial)?\.?\s*sec(?:urity)?\.?(?:\s*(?:no|number|#))?|tax\s*id(?:entification)?\s*(?:no|number|#)?\s*\(?ssn\)?|driver'?s?\s*licen[cs]e(?:\s*(?:no|number|#))?|d\/?l\s*(?:no|number|#)|passport\s*(?:no|number|#)|itin|tin)\b[\s:#.\-]*([A-Z0-9][A-Z0-9\- ]{4,}[0-9])/gi;
const SSN_BARE_AFTER_KEYWORD = /\b(?:ssn|social\s+security)\b[^0-9]{0,20}(\d{9})\b/gi;

export const REDACTED = "[REDACTED]";

export interface SensitiveScan {
  found: boolean;
  /** Human-readable kinds that matched, never the values themselves. */
  kinds: string[];
}

export function scanSensitive(text: string | null | undefined): SensitiveScan {
  if (!text) return { found: false, kinds: [] };
  const kinds = new Set<string>();
  if (new RegExp(SSN_DASHED.source).test(text)) kinds.add("SSN-like number");
  if (new RegExp(SSN_BARE_AFTER_KEYWORD.source, "i").test(text)) kinds.add("SSN");
  const kw = new RegExp(ID_KEYWORD.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = kw.exec(text))) {
    if (/\d/.test(m[1] ?? "")) kinds.add("personal ID number");
  }
  return { found: kinds.size > 0, kinds: [...kinds] };
}

export function redactSensitive(text: string): { text: string; redacted: boolean } {
  let out = text.replace(new RegExp(SSN_DASHED.source, "g"), REDACTED);
  out = out.replace(new RegExp(SSN_BARE_AFTER_KEYWORD.source, "gi"), (full, num: string) =>
    full.replace(num, REDACTED),
  );
  out = out.replace(new RegExp(ID_KEYWORD.source, "gi"), (full, num: string) =>
    /\d/.test(num) ? full.replace(num, REDACTED) : full,
  );
  return { text: out, redacted: out !== text };
}

/** Redact every string inside a JSON-like value. Returns whether anything was redacted. */
export function redactDeep<T>(value: T): { value: T; redacted: boolean } {
  let redacted = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const r = redactSensitive(v);
      if (r.redacted) redacted = true;
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return { value: walk(value) as T, redacted };
}
