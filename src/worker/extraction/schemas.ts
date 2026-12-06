// Structured-output schemas for the two Claude calls in an extraction run.
//   1. DocumentExtraction: read ONE file, report everything it says (with page + quote).
//   2. Reconciliation: combine every document's findings for a store, apply source precedence,
//      and propose the tracker values.

import { z } from "zod/v4";
import { CLEANUP_ISSUE_TYPES, DOC_TYPES, EVENT_TYPES } from "../../shared/constants";

const PageNumber = z
  .number()
  .int()
  .nullable()
  .describe("1-based page number within the file as uploaded (the PDF page index, not the page number printed on the page). null for Word files or when unknown.");

const PageIssue = z.object({
  page: PageNumber,
  description: z.string().describe("What is on the page and why it needs a person (no personal ID numbers)."),
});

export const Finding = z.object({
  field: z
    .string()
    .describe(
      "Field name. Prefer: landlord, tenant, guarantor, premises_address, sqft, commencement, rent_commencement, term, expiration, options, notice, notice_deadline, exercise, rent_monthly, rent_annual, renewal_rent, deposit, amendment_executed, assignment, TI, insurance, exclusives, use, CAM, percentage_rent, radius, co_tenancy, termination_right. Add others as found.",
    ),
  value: z.string().describe("The term exactly as the quote supports it. Dates as YYYY-MM-DD when the document states a full date."),
  page: PageNumber,
  page_note: z.string().nullable().describe("e.g. 'stamped page 12' when the printed page differs from the PDF page."),
  quote: z.string().describe("Short verbatim excerpt (under 300 characters) that supports the value."),
  note: z.string().nullable(),
});

export const RentPeriod = z.object({
  period_label: z.string().describe("As written, e.g. 'Years 6-10' or 'Lease Years 1-5'."),
  start_date: z.string().nullable().describe("YYYY-MM-DD only if the document states it."),
  end_date: z.string().nullable().describe("YYYY-MM-DD only if the document states it."),
  annual_rent: z.number().nullable(),
  monthly_rent: z.number().nullable(),
  page: PageNumber,
  quote: z.string(),
  note: z.string().nullable(),
});

export const DocumentExtraction = z.object({
  document: z.object({
    doc_type: z.enum(DOC_TYPES),
    title: z.string().describe("Descriptive title, e.g. 'Second Amendment to Lease'."),
    document_date: z
      .string()
      .nullable()
      .describe("Date the document was signed (YYYY-MM-DD). Use the effective date only if no signature date is shown. null if not stated."),
    document_date_basis: z.string().nullable(),
    store_number_mentioned: z.string().nullable(),
    premises_address: z.string().nullable(),
    landlord_entity: z.string().nullable(),
    tenant_entity: z.string().nullable(),
    execution: z.enum(["fully_executed", "tenant_signed_only", "landlord_signed_only", "unsigned", "unclear"]),
    execution_note: z.string(),
    is_draft: z.boolean().describe("True for drafts, redlines, LOIs not yet signed, or documents marked DRAFT."),
    summary: z.string().describe("Two or three sentences on what the document does."),
  }),
  findings: z.array(Finding),
  rent_schedule: z.array(RentPeriod),
  handwritten_dates: z.array(PageIssue),
  struck_through_terms: z.array(PageIssue),
  unreadable_pages: z.array(PageIssue),
  personal_id_numbers_present: z
    .boolean()
    .describe("True if any SSN, driver's license, passport or similar personal ID number appears. Never output the number."),
  personal_id_pages: z.array(z.number().int()),
  issues: z.array(
    z.object({
      issue_type: z.enum(CLEANUP_ISSUE_TYPES),
      detail: z.string(),
      suggested_action: z.string(),
      page: PageNumber,
    }),
  ),
});
export type DocumentExtraction = z.infer<typeof DocumentExtraction>;

const Source = z.object({
  document_id: z.number().int(),
  page: PageNumber,
  quote: z.string(),
});

const TextValue = z.object({
  value: z.string().nullable(),
  source: Source.nullable(),
  note: z.string().nullable(),
});
const NumberValue = z.object({
  value: z.number().nullable(),
  source: Source.nullable(),
  note: z.string().nullable(),
});
const DateValue = z.object({
  value: z.string().nullable().describe("YYYY-MM-DD"),
  basis: z.enum(["stated", "computed_commencement_plus_term", "computed_expiration_minus_notice", "none"]),
  source: Source.nullable().describe("The document, page and quote stating the date (or, for computed dates, the term/notice language used)."),
  basis_detail: z.string().nullable().describe("For computed dates: the arithmetic, e.g. '2029-05-31 minus 180 days'."),
});

export const Reconciliation = z.object({
  location: z.object({
    landlord: TextValue,
    sqft: NumberValue,
    address: TextValue,
    city: TextValue,
    state: TextValue,
    lease_commencement: DateValue,
    lease_expiration: DateValue,
    expiration_basis: z
      .string()
      .describe("'Stated in document - <which document>', 'Computed: <commencement> + <term> (<document>)', or exactly 'Gap - needs commencement letter'."),
    options: TextValue,
    notice_period: TextValue,
    renewal_notice_deadline: DateValue,
    base_rent_monthly: NumberValue,
    base_rent_annual: NumberValue,
    rent_note: z.string().nullable(),
    security_deposit: TextValue,
  }),
  data_flags: z.array(z.string()).describe("Full replacement list for the store's data_flags cell."),
  lease_terms: z.array(
    z.object({
      field: z.string(),
      value: z.string(),
      document_id: z.number().int(),
      page: PageNumber,
      quote: z.string(),
      note: z.string().nullable(),
    }),
  ),
  critical_date_notes: z.array(
    z.object({
      event_type: z.enum(EVENT_TYPES),
      action_note: z.string().describe("What Mason or the landlord needs to do; say so plainly if a deadline has passed or an exercise letter is missing."),
    }),
  ),
  rent_schedule: z.array(
    z.object({
      period_label: z.string(),
      start_date: z.string().nullable(),
      end_date: z.string().nullable(),
      annual_rent: z.number().nullable(),
      monthly_rent: z.number().nullable(),
      document_id: z.number().int(),
      page: PageNumber,
      source_note: z.string().nullable(),
    }),
  ),
  links: z.object({
    lease_document_id: z.number().int().nullable(),
    amendment_document_ids_latest_first: z.array(z.number().int()),
    commencement_document_id: z.number().int().nullable(),
  }),
  cleanup: z.array(
    z.object({
      issue_type: z.enum(CLEANUP_ISSUE_TYPES),
      priority: z.enum(["High", "Medium", "Low"]),
      document_id: z.number().int().nullable(),
      detail: z.string(),
      suggested_action: z.string(),
    }),
  ),
  report: z.object({
    left_blank: z.array(z.object({ field: z.string(), reason: z.string() })),
    mason_should_confirm: z.array(z.string()),
    summary: z.string(),
  }),
});
export type Reconciliation = z.infer<typeof Reconciliation>;
