// Writes a reconciliation into the tracker. This is where the script's rules are enforced in
// code, regardless of what the model returned:
//   - every value needs a citation to one of the store's documents, or it is not written
//   - dates must be real calendar dates; only the two allowed calculations are accepted
//   - formula columns are never stored; retired LC columns are never touched
//   - existing values are never blanked; address conflicts are flagged, not overwritten
//   - personal ID numbers are redacted and logged as "Sensitive data"
//   - review_status goes back to "AI-extracted, pending Mason review" when anything changes
//   - every change is written to the audit log

import {
  EVENT_LEASE_EXPIRATION,
  EVENT_RENEWAL_NOTICE,
  EXPIRATION_GAP,
  REVIEW_PENDING,
  REVIEW_VERIFIED,
  type CleanupPriority,
} from "../../shared/constants";
import { computeLocation, storeWithinAlertWindow } from "../../shared/computed";
import { addDays, addMonths, isIsoDate } from "../../shared/dates";
import { isWordFile } from "../../shared/naming";
import { redactDeep } from "../../shared/sensitive";
import { VERIFICATION_DOCUMENT } from "../../shared/constants";
import type { CleanupRow, CriticalDateRow, DocumentRow, LeaseTermRow, LocationRow, RentRow, RunReport } from "../../shared/types";
import { all, audit, getExclusion, getLocation, nowIso, run, same, type AuditEntry, type Db } from "../db";
import { FIXTURE_FLAG } from "./extractor";
import type { DocumentExtraction, Reconciliation } from "./schemas";

export interface ApplyContext {
  db: Db;
  storeId: string;
  runId: number | null;
  today: string;
  actor: string;
  documents: DocumentRow[];
  extractions: Map<number, DocumentExtraction>;
  isFixture?: boolean;
}

type Source = { document_id: number; page: number | null; quote: string } | null;

export function documentLink(doc: Pick<DocumentRow, "id" | "link" | "r2_key">, page?: number | null): string {
  const base = doc.r2_key ? `/api/documents/${doc.id}/file` : doc.link || `/api/documents/${doc.id}/file`;
  return page && doc.r2_key ? `${base}#page=${page}` : base;
}

function sourceText(doc: DocumentRow, page: number | null | undefined): string {
  return page ? `${doc.file_title}, p. ${page}` : doc.file_title;
}

/** "180 days prior" / "six (6) months" → candidate deadlines; the latest one is the deadline. */
export function deadlineFromNotice(expiration: string, notice: string): string | null {
  const re = /\(?(\d{1,3})\)?\s*(?:full\s+|calendar\s+|business\s+)?(days?|months?)\b/gi;
  const candidates: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(notice))) {
    if (/business/i.test(m[0])) return null; // business days: leave to a person
    const n = Number(m[1]);
    candidates.push(/^month/i.test(m[2]) ? addMonths(expiration, -n) : addDays(expiration, -n));
  }
  if (!candidates.length) return null;
  return candidates.sort().at(-1) ?? null;
}

export async function applyReconciliation(ctx: ApplyContext, input: Reconciliation): Promise<RunReport> {
  const { db, storeId, today } = ctx;
  const exclusion = await getExclusion(db, storeId);
  if (exclusion) {
    throw new Error(
      exclusion.kind === "pipeline_only"
        ? `${storeId} is ${exclusion.note ?? "pipeline only"}; it is not added to Locations.`
        : `${storeId} is excluded from the tracker (${exclusion.note ?? exclusion.kind}).`,
    );
  }

  const { value: rec, redacted: sensitiveRedacted } = redactDeep(input);
  const docs = new Map(ctx.documents.map((d) => [d.id, d]));
  const report: RunReport = {
    fields_updated: [],
    left_blank: [...rec.report.left_blank],
    cleanup_added: [],
    mason_should_confirm: [...rec.report.mason_should_confirm],
    kept_existing: [],
    conflicts: [],
    documents: [],
    review_status_changed: false,
    summary: rec.report.summary,
  };
  const auditEntries: AuditEntry[] = [];
  const ai = (entity: string, entity_id: string | number, field: string | null, old_value: unknown, new_value: unknown, note?: string) =>
    auditEntries.push({ actor: ctx.actor, actor_type: "ai", entity, entity_id, store_id: storeId, field, old_value, new_value, note, run_id: ctx.runId });

  const cited = (src: Source): { doc: DocumentRow; page: number | null; quote: string } | null => {
    if (!src) return null;
    const doc = docs.get(src.document_id);
    return doc ? { doc, page: src.page, quote: src.quote } : null;
  };

  // ---------------------------------------------------------------- Locations row
  let existing = await getLocation(db, storeId);
  if (!existing) {
    await run(db, "INSERT INTO locations (store_id, review_status, updated_by) VALUES (?, ?, ?)", storeId, REVIEW_PENDING, ctx.actor);
    ai("locations", storeId, null, null, storeId, "Store row created by extraction");
    existing = (await getLocation(db, storeId))!;
  }
  const cur = existing;
  const updates: Partial<Record<keyof LocationRow, string | number | null>> = {};
  const extraFlags: string[] = [];
  let contentChanged = false;

  const setField = (field: keyof LocationRow, value: string | number | null, why?: string) => {
    if (same(cur[field], value)) return;
    updates[field] = value;
    report.fields_updated.push(`${field}: ${fmt(cur[field])} → ${fmt(value)}${why ? ` (${why})` : ""}`);
    ai("locations", storeId, field, cur[field], value, why);
  };
  const noteBlank = (field: string, reason: string) => {
    if (!report.left_blank.some((b) => b.field === field)) report.left_blank.push({ field, reason });
  };
  const keepOrBlank = (field: keyof LocationRow, reason: string) => {
    if (cur[field] != null && cur[field] !== "") {
      report.kept_existing.push(`${field}: kept ${fmt(cur[field])} (${reason})`);
    } else {
      noteBlank(field, reason);
    }
  };

  const L = rec.location;

  // Plain text / number fields that require a citation.
  const simple: [keyof LocationRow, { value: string | number | null; source: Source; note: string | null }][] = [
    ["landlord", L.landlord],
    ["sqft", L.sqft],
    ["options", L.options],
    ["notice_period", L.notice_period],
    ["security_deposit", L.security_deposit],
    ["base_rent_monthly", L.base_rent_monthly],
    ["base_rent_annual", L.base_rent_annual],
  ];
  const finalValue: Partial<Record<keyof LocationRow, string | number | null>> = {};
  for (const [field, v] of simple) {
    if (v.value == null || v.value === "") {
      keepOrBlank(field, "not stated in the uploaded documents");
      finalValue[field] = cur[field] as string | number | null;
      continue;
    }
    const c = cited(v.source);
    if (!c) {
      report.conflicts.push(`${field}: "${v.value}" was proposed without a citation to this store's documents, so it was not written.`);
      keepOrBlank(field, "no citation");
      finalValue[field] = cur[field] as string | number | null;
      continue;
    }
    setField(field, v.value, `${sourceText(c.doc, c.page)}${v.note ? `; ${v.note}` : ""}`);
    finalValue[field] = v.value;
  }

  // Address, city, state: fill blanks from the lease premises; never overwrite, flag conflicts.
  for (const field of ["address", "city", "state"] as const) {
    const v = L[field];
    if (!v.value) continue;
    const c = cited(v.source);
    if (!c) continue;
    if (cur[field] == null || cur[field] === "") {
      setField(field, v.value, sourceText(c.doc, c.page));
    } else if (!same(String(cur[field]).toLowerCase(), v.value.toLowerCase())) {
      extraFlags.push(`${field} conflict: ${sourceText(c.doc, c.page)} says "${v.value}"; tracker has "${cur[field]}" (not changed)`);
      report.conflicts.push(`${field}: lease says "${v.value}", tracker has "${cur[field]}". Left unchanged and flagged.`);
    }
  }

  // Dates.
  const commencement = L.lease_commencement;
  let commencementFinal: string | null = (cur.lease_commencement as string | null) ?? null;
  if (commencement.value) {
    const c = cited(commencement.source);
    if (!isIsoDate(commencement.value)) {
      report.conflicts.push(`lease_commencement: "${commencement.value}" is not a complete calendar date; not written.`);
    } else if (commencement.basis !== "stated" || !c) {
      report.conflicts.push(`lease_commencement: must be stated in a document with a citation; "${commencement.value}" was not written.`);
    } else {
      setField("lease_commencement", commencement.value, sourceText(c.doc, c.page));
      commencementFinal = commencement.value;
    }
  } else {
    keepOrBlank("lease_commencement", "no document states the commencement date");
  }

  const expiration = L.lease_expiration;
  let expirationFinal: string | null = (cur.lease_expiration as string | null) ?? null;
  let expirationWritten = false;
  if (expiration.value) {
    const c = cited(expiration.source);
    const okBasis =
      expiration.basis === "stated" || (expiration.basis === "computed_commencement_plus_term" && !!commencementFinal);
    if (!isIsoDate(expiration.value)) {
      report.conflicts.push(`lease_expiration: "${expiration.value}" is not a complete calendar date; not written.`);
    } else if (!okBasis || !c) {
      report.conflicts.push(`lease_expiration: "${expiration.value}" is not stated in a document (or computable from a stated commencement date and term); not written.`);
    } else {
      setField("lease_expiration", expiration.value, `${sourceText(c.doc, c.page)}${expiration.basis_detail ? `; ${expiration.basis_detail}` : ""}`);
      expirationFinal = expiration.value;
      expirationWritten = true;
      if (expiration.basis === "computed_commencement_plus_term") {
        report.mason_should_confirm.push(`Expiration ${expiration.value} was computed (${expiration.basis_detail ?? "commencement + term"}). Confirm against the lease.`);
      }
    }
  } else {
    keepOrBlank("lease_expiration", "no document states the expiration (or the commencement date needed to compute it)");
  }

  let basis = (L.expiration_basis || "").trim();
  if (!expirationWritten && !cur.lease_expiration) basis = EXPIRATION_GAP;
  if (expirationWritten || !cur.lease_expiration) {
    if (basis) setField("expiration_basis", basis);
  }

  const notice = L.renewal_notice_deadline;
  const noticePeriod = (finalValue.notice_period as string | null) ?? null;
  if (notice.value) {
    const c = cited(notice.source);
    let value = notice.value;
    let detail = notice.basis_detail ?? undefined;
    let ok = isIsoDate(value) && !!c;
    if (ok && notice.basis === "computed_expiration_minus_notice") {
      if (!expirationFinal || !noticePeriod) {
        ok = false;
      } else {
        const computed = deadlineFromNotice(expirationFinal, noticePeriod);
        if (computed && computed !== value) {
          report.conflicts.push(`renewal_notice_deadline: model proposed ${value}; ${expirationFinal} minus "${noticePeriod}" is ${computed}. Wrote ${computed}.`);
          value = computed;
        }
        detail = `computed: ${expirationFinal} minus ${noticePeriod}`;
        if (!computed) report.mason_should_confirm.push(`Notice deadline ${value} was computed from "${noticePeriod}". Confirm the arithmetic.`);
      }
    } else if (ok && notice.basis !== "stated") {
      ok = false;
    }
    if (ok) {
      setField("renewal_notice_deadline", value, `${sourceText(c!.doc, c!.page)}${detail ? `; ${detail}` : ""}`);
    } else {
      report.conflicts.push(`renewal_notice_deadline: "${notice.value}" is not supported by a stated date or an allowed calculation; not written.`);
      keepOrBlank("renewal_notice_deadline", "not supported by the documents");
    }
  } else if (expirationFinal && noticePeriod && expirationWritten) {
    // The model left it blank although expiration and notice period are known: compute it, as the script allows.
    const computed = deadlineFromNotice(expirationFinal, noticePeriod);
    if (computed) {
      setField("renewal_notice_deadline", computed, `computed: ${expirationFinal} minus ${noticePeriod}`);
      report.mason_should_confirm.push(`Notice deadline ${computed} was computed from expiration minus "${noticePeriod}".`);
    } else {
      keepOrBlank("renewal_notice_deadline", "notice period could not be converted to a date");
    }
  } else {
    keepOrBlank("renewal_notice_deadline", "no stated deadline and no expiration + notice period to compute one");
  }

  if (rec.location.rent_note) setField("rent_note", rec.location.rent_note);

  // Data flags: model's full list + conflicts + Word-only sources (+ fixture marker).
  const wordOnlyLease =
    ctx.documents.some((d) => d.category === "lease" && isWordFile(d.file_title)) &&
    !ctx.documents.some((d) => d.category === "lease" && !isWordFile(d.file_title));
  const flags = [...rec.data_flags, ...extraFlags];
  if (wordOnlyLease && !flags.some((f) => /word/i.test(f))) flags.push("Lease source is a Word file (no signed PDF)");
  if (ctx.isFixture && !flags.includes(FIXTURE_FLAG)) flags.unshift(FIXTURE_FLAG);
  const flagsText = [...new Set(flags.map((f) => f.trim()).filter(Boolean))].join("; ") || null;
  if (!same(cur.data_flags, flagsText)) {
    updates.data_flags = flagsText;
    ai("locations", storeId, "data_flags", cur.data_flags, flagsText);
  }

  // Links (columns Y–AA).
  const link = rec.links;
  const leaseDoc = link.lease_document_id != null ? docs.get(link.lease_document_id) : undefined;
  if (leaseDoc) {
    setLink("lease_url", "lease_label", documentLink(leaseDoc), isWordFile(leaseDoc.file_title) ? "Lease (Word, no signed PDF)" : "Lease PDF");
  }
  const amendments = link.amendment_document_ids_latest_first.map((id) => docs.get(id)).filter((d): d is DocumentRow => !!d);
  if (amendments.length) {
    const label = amendments.length > 1 ? `Amendment (+${amendments.length - 1} more - Documents tab)` : "Amendment";
    setLink("amendment_url", "amendment_label", documentLink(amendments[0]), label);
  }
  const cdaDoc = link.commencement_document_id != null ? docs.get(link.commencement_document_id) : undefined;
  if (cdaDoc) setLink("commencement_url", "commencement_label", documentLink(cdaDoc), "Commencement Letter");

  function setLink(urlField: keyof LocationRow, labelField: keyof LocationRow, url: string, label: string) {
    if (!same(cur[urlField], url)) {
      updates[urlField] = url;
      ai("locations", storeId, urlField as string, cur[urlField], url);
    }
    if (!same(cur[labelField], label)) {
      updates[labelField] = label;
      ai("locations", storeId, labelField as string, cur[labelField], label);
    }
  }

  // ---------------------------------------------------------------- Lease Terms
  const terms = await all<LeaseTermRow>(db, "SELECT * FROM lease_terms WHERE store_id = ?", storeId);
  const seenFields = new Set<string>();
  for (const t of rec.lease_terms) {
    const field = t.field.trim();
    if (!field || seenFields.has(field.toLowerCase())) continue;
    seenFields.add(field.toLowerCase());
    const doc = docs.get(t.document_id);
    if (!doc) {
      report.conflicts.push(`Lease term "${field}" cited an unknown document; not written.`);
      continue;
    }
    const page = t.page == null ? null : String(t.page);
    const link = documentLink(doc, t.page);
    const prior = terms.find((r) => r.field.toLowerCase() === field.toLowerCase());
    if (prior) {
      if (same(prior.value, t.value) && same(prior.page, page) && same(prior.document_id, doc.id)) continue;
      await run(
        db,
        `UPDATE lease_terms SET value = ?, page = ?, quote = ?, source_file = ?, source_link = ?, document_id = ?,
           extracted_on = ?, reviewed = ?, reviewed_by = NULL, reviewed_at = NULL, updated_at = ? WHERE id = ?`,
        t.value, page, t.quote, doc.file_title, link, doc.id, today, REVIEW_PENDING, nowIso(), prior.id,
      );
      ai("lease_terms", prior.id, field, prior.value, t.value, sourceText(doc, t.page));
    } else {
      await run(
        db,
        `INSERT INTO lease_terms (store_id, field, value, page, quote, source_file, source_link, document_id, extracted_on, reviewed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        storeId, field, t.value, page, t.quote, doc.file_title, link, doc.id, today, REVIEW_PENDING,
      );
      ai("lease_terms", field, field, null, t.value, sourceText(doc, t.page));
    }
    contentChanged = true;
  }

  // ---------------------------------------------------------------- Locations write
  const locationChanged = Object.keys(updates).some((k) => k !== "data_flags");
  const finalRow: LocationRow = { ...cur, ...(updates as Partial<LocationRow>) };

  // ---------------------------------------------------------------- Critical Dates
  const dateNotes = new Map(rec.critical_date_notes.map((n) => [n.event_type, n.action_note]));
  const dates = await all<CriticalDateRow>(db, "SELECT * FROM critical_dates WHERE store_id = ?", storeId);
  for (const [eventType, value, src] of [
    [EVENT_LEASE_EXPIRATION, finalRow.lease_expiration, L.lease_expiration.source],
    [EVENT_RENEWAL_NOTICE, finalRow.renewal_notice_deadline, L.renewal_notice_deadline.source],
  ] as const) {
    if (!value || !isIsoDate(value)) continue;
    const c = cited(src);
    const sourceLabel = c ? sourceText(c.doc, c.page) : cur.expiration_basis ?? null;
    const fieldsToSet = {
      event_date: value,
      notice_period: finalRow.notice_period,
      verification: VERIFICATION_DOCUMENT,
      landlord: finalRow.landlord,
      source: sourceLabel,
      action_note: dateNotes.get(eventType) ?? null,
      location_name: finalRow.location_name,
      document_id: c?.doc.id ?? null,
    };
    const open = dates.find((d) => d.event_type === eventType && d.status === "Open");
    if (open) {
      const changed = (Object.keys(fieldsToSet) as (keyof typeof fieldsToSet)[]).filter((k) => !same(open[k], fieldsToSet[k]));
      if (!changed.length) continue;
      await run(
        db,
        `UPDATE critical_dates SET event_date = ?, notice_period = ?, verification = ?, landlord = ?, source = ?, action_note = ?,
           location_name = ?, document_id = ?, updated_at = ? WHERE event_id = ?`,
        fieldsToSet.event_date, fieldsToSet.notice_period, fieldsToSet.verification, fieldsToSet.landlord, fieldsToSet.source,
        fieldsToSet.action_note, fieldsToSet.location_name, fieldsToSet.document_id, nowIso(), open.event_id,
      );
      for (const k of changed) ai("critical_dates", open.event_id, k, open[k], fieldsToSet[k]);
      if (changed.includes("event_date")) contentChanged = true;
    } else {
      const id = `${storeId}-${eventType === EVENT_LEASE_EXPIRATION ? "EXP" : "NTC"}-${value}`;
      if (dates.some((d) => d.event_id === id)) continue; // already recorded (e.g. resolved earlier)
      await run(
        db,
        `INSERT INTO critical_dates (event_id, store_id, location_name, event_type, event_date, notice_period, verification,
           landlord, source, action_note, document_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, storeId, fieldsToSet.location_name, eventType, value, fieldsToSet.notice_period, fieldsToSet.verification,
        fieldsToSet.landlord, fieldsToSet.source, fieldsToSet.action_note, fieldsToSet.document_id,
      );
      ai("critical_dates", id, "event_date", null, value, eventType);
      contentChanged = true;
    }
  }

  // ---------------------------------------------------------------- Rent Schedule
  const rents = await all<RentRow>(db, "SELECT * FROM rent_schedule WHERE store_id = ?", storeId);
  for (const r of rec.rent_schedule) {
    const doc = docs.get(r.document_id);
    if (!doc) {
      report.conflicts.push(`Rent period "${r.period_label}" cited an unknown document; not written.`);
      continue;
    }
    const start = r.start_date && isIsoDate(r.start_date) ? r.start_date : null;
    const end = r.end_date && isIsoDate(r.end_date) ? r.end_date : null;
    const match = rents.find((x) =>
      start && end ? x.period_start === start && x.period_end === end : (x.period_label ?? "").toLowerCase() === r.period_label.toLowerCase(),
    );
    const page = r.page == null ? null : String(r.page);
    if (match) {
      const same4 =
        same(match.annual_rent, r.annual_rent) && same(match.monthly_rent, r.monthly_rent) && same(match.document_id, doc.id) && same(match.period_label, r.period_label);
      if (same4) continue;
      await run(
        db,
        `UPDATE rent_schedule SET period_label = ?, period_start = ?, period_end = ?, annual_rent = ?, monthly_rent = ?,
           source_document = ?, page = ?, source_note = ?, document_id = ?, location_name = ?,
           verified = CASE WHEN verified = 'Yes' THEN 'No' ELSE verified END, verified_by = NULL, verified_at = NULL, updated_at = ?
         WHERE rent_id = ?`,
        r.period_label, start, end, r.annual_rent, r.monthly_rent, doc.file_title, page, r.source_note, doc.id,
        finalRow.location_name, nowIso(), match.rent_id,
      );
      ai("rent_schedule", match.rent_id, "annual_rent", match.annual_rent, r.annual_rent, `${r.period_label}; ${sourceText(doc, r.page)}`);
    } else {
      const id = `R-${storeId}-${crypto.randomUUID().slice(0, 8)}`;
      await run(
        db,
        `INSERT INTO rent_schedule (rent_id, store_id, location_name, period_label, period_start, period_end, annual_rent,
           monthly_rent, source_document, page, source_note, verified, document_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'No', ?)`,
        id, storeId, finalRow.location_name, r.period_label, start, end, r.annual_rent, r.monthly_rent, doc.file_title, page,
        r.source_note, doc.id,
      );
      ai("rent_schedule", id, "period", null, `${r.period_label}: ${r.annual_rent ?? "?"}/yr`, sourceText(doc, r.page));
    }
    contentChanged = true;
  }

  // ---------------------------------------------------------------- review status + location write
  if (locationChanged || contentChanged) {
    if (cur.review_status !== REVIEW_PENDING) {
      updates.review_status = REVIEW_PENDING;
      report.review_status_changed = true;
      ai("locations", storeId, "review_status", cur.review_status, REVIEW_PENDING,
        cur.review_status === REVIEW_VERIFIED ? "Changed by extraction after verification" : undefined);
    }
  }
  if (Object.keys(updates).length) {
    const cols = Object.keys(updates);
    await run(
      db,
      `UPDATE locations SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE store_id = ?`,
      ...cols.map((c) => updates[c as keyof LocationRow] ?? null),
      nowIso(),
      ctx.actor,
      storeId,
    );
  }

  // ---------------------------------------------------------------- Mason Cleanup
  const afterRow = (await getLocation(db, storeId))!;
  const urgent = storeWithinAlertWindow(computeLocation(afterRow, today));
  const openCleanup = await all<CleanupRow>(db, "SELECT * FROM cleanup WHERE store_id = ? AND status != 'Done'", storeId);
  const wanted: { issue_type: string; priority: CleanupPriority; doc?: DocumentRow; detail: string; suggested_action: string }[] = [];
  for (const c of rec.cleanup) {
    const doc = c.document_id != null ? docs.get(c.document_id) : undefined;
    wanted.push({ issue_type: c.issue_type, priority: c.priority, doc, detail: c.detail, suggested_action: c.suggested_action });
  }
  for (const doc of ctx.documents) {
    const x = ctx.extractions.get(doc.id);
    if (x?.personal_id_numbers_present) {
      wanted.push({
        issue_type: "Sensitive data",
        priority: "High",
        doc,
        detail: `Personal ID numbers appear on page(s) ${x.personal_id_pages.join(", ") || "?"}. They were not copied into the tracker.`,
        suggested_action: "Limit access to this file. Never paste the numbers into the sheet, a prompt response, Slack or email.",
      });
    }
    if (x?.handwritten_dates.length) {
      wanted.push({
        issue_type: "Handwritten dates - confirm",
        priority: "Medium",
        doc,
        detail: x.handwritten_dates.map((h) => `p. ${h.page ?? "?"}: ${h.description}`).join("; "),
        suggested_action: "Read the handwritten dates in the PDF and confirm the extracted values.",
      });
    }
    if (x?.unreadable_pages.length) {
      wanted.push({
        issue_type: "Unreadable page - read PDF",
        priority: "Medium",
        doc,
        detail: x.unreadable_pages.map((h) => `p. ${h.page ?? "?"}: ${h.description}`).join("; "),
        suggested_action: "Read these pages in the PDF; fill any missing terms by hand.",
      });
    }
    if (x?.struck_through_terms.length) {
      report.mason_should_confirm.push(
        `${doc.file_title}: struck-through terms on ${x.struck_through_terms.map((s) => `p. ${s.page ?? "?"}`).join(", ")}.`,
      );
    }
    if (isWordFile(doc.file_title) && !doc.is_draft) {
      const signedPdfExists = ctx.documents.some((d) => d.id !== doc.id && d.doc_type === doc.doc_type && !isWordFile(d.file_title));
      if (!signedPdfExists) {
        wanted.push({
          issue_type: "Word file, no signed PDF",
          priority: "Medium",
          doc,
          detail: `${doc.file_title} is a Word file and no signed PDF of this document is on file.`,
          suggested_action: "Upload the executed, searchable PDF.",
        });
      }
    }
    if (x && !doc.doc_date && !x.document.document_date) {
      wanted.push({
        issue_type: "Rename file",
        priority: "Low",
        doc,
        detail: "The signing date could not be determined, so the file keeps its original name.",
        suggested_action: "Rename to '<store #> - <DocType> - <YYYY-MM-DD>' with the date signed.",
      });
    }
  }
  if (sensitiveRedacted) {
    wanted.push({
      issue_type: "Sensitive data",
      priority: "High",
      detail: "The extraction output contained a personal ID number; it was redacted before writing to the tracker.",
      suggested_action: "Check which document contains personal ID numbers and restrict access to it.",
    });
  }
  if ((afterRow.expiration_basis ?? "") === EXPIRATION_GAP && !wanted.some((w) => w.issue_type === "Missing commencement letter")) {
    wanted.push({
      issue_type: "Missing commencement letter",
      priority: "High",
      doc: leaseDoc,
      detail: "Expiration is defined by a formula and no commencement letter states the date.",
      suggested_action: "Get the Commencement Date Agreement / commencement letter from the landlord and upload it.",
    });
  }

  const added = new Set<string>();
  for (const w of wanted) {
    const key = `${w.issue_type}|${w.doc?.id ?? ""}`;
    if (added.has(key)) continue;
    added.add(key);
    if (openCleanup.some((c) => c.issue_type === w.issue_type && (c.document_id ?? null) === (w.doc?.id ?? null))) continue;
    const priority: CleanupPriority = urgent ? "URGENT" : w.priority;
    await run(
      db,
      `INSERT INTO cleanup (store_id, issue_type, priority, file_title, link, detail, suggested_action, status, document_id, source, run_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', ?, 'ai', ?, ?)`,
      storeId, w.issue_type, priority, w.doc?.file_title ?? null, w.doc ? documentLink(w.doc) : null, w.detail,
      w.suggested_action, w.doc?.id ?? null, ctx.runId, ctx.actor,
    );
    ai("cleanup", w.issue_type, "issue", null, w.detail);
    report.cleanup_added.push({ issue_type: w.issue_type, priority, detail: w.detail });
  }

  await audit(db, auditEntries);
  return report;
}

function fmt(v: unknown): string {
  if (v == null || v === "") return "(blank)";
  return typeof v === "number" ? String(v) : `"${String(v)}"`;
}
