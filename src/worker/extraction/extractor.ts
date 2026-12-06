// The two Claude calls behind an extraction run, plus a fixture extractor for local demos/tests.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod/v4";
import { addDays } from "../../shared/dates";
import { parseStandardFileName } from "../../shared/naming";
import type { Env } from "../env";
import { docxToText } from "./docx";
import {
  DOCUMENT_SYSTEM_PROMPT,
  RECONCILE_SYSTEM_PROMPT,
  documentUserPrompt,
  reconcileUserPrompt,
} from "./prompts";
import { DocumentExtraction, Reconciliation } from "./schemas";

export interface ExtractorDocument {
  storeId: string;
  fileTitle: string;
  kind: "pdf" | "docx";
  bytes: Uint8Array;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
}

export interface Extractor {
  readonly model: string;
  readonly isFixture: boolean;
  extractDocument(doc: ExtractorDocument): Promise<{ result: DocumentExtraction; usage: TokenUsage }>;
  reconcile(input: unknown, today: string): Promise<{ result: Reconciliation; usage: TokenUsage }>;
}

/** Errors that will not go away on retry (bad file, refusal, invalid output). */
export class PermanentExtractionError extends Error {}

/** The Claude API accepts up to 32 MB per request; base64 adds a third. */
export const MAX_PDF_BYTES = 22 * 1024 * 1024;

export function makeExtractor(env: Env): Extractor {
  if (env.EXTRACTION_MODE === "fixture") return new FixtureExtractor();
  if (!env.ANTHROPIC_API_KEY) {
    throw new PermanentExtractionError(
      "ANTHROPIC_API_KEY is not set. Add it with `wrangler secret put ANTHROPIC_API_KEY` (or .dev.vars locally).",
    );
  }
  return new ClaudeExtractor(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL || "claude-opus-5-5");
}

export class ClaudeExtractor implements Extractor {
  readonly isFixture = false;
  private client: Anthropic;
  constructor(apiKey: string, readonly model: string) {
    this.client = new Anthropic({ apiKey });
  }

  async extractDocument(doc: ExtractorDocument) {
    let documentBlock: Anthropic.Beta.BetaRequestDocumentBlock;
    if (doc.kind === "pdf") {
      if (doc.bytes.byteLength > MAX_PDF_BYTES) {
        throw new PermanentExtractionError(
          `File is ${(doc.bytes.byteLength / 1048576).toFixed(1)} MB; the limit for extraction is ${MAX_PDF_BYTES / 1048576} MB. Split the PDF or upload a smaller scan.`,
        );
      }
      documentBlock = {
        type: "document",
        title: doc.fileTitle,
        source: { type: "base64", media_type: "application/pdf", data: Buffer.from(doc.bytes).toString("base64") },
      };
    } else {
      let text: string;
      try {
        text = docxToText(doc.bytes);
      } catch (err) {
        throw new PermanentExtractionError(`Could not read the Word file: ${(err as Error).message}`);
      }
      if (!text.trim()) throw new PermanentExtractionError("The Word file has no readable text.");
      documentBlock = {
        type: "document",
        title: doc.fileTitle,
        source: { type: "text", media_type: "text/plain", data: text },
      };
    }
    return this.call(DOCUMENT_SYSTEM_PROMPT, DocumentExtraction, [
      documentBlock,
      { type: "text", text: documentUserPrompt({ storeId: doc.storeId, fileTitle: doc.fileTitle, isWord: doc.kind === "docx" }) },
    ]);
  }

  async reconcile(input: unknown, today: string) {
    return this.call(RECONCILE_SYSTEM_PROMPT, Reconciliation, [{ type: "text", text: reconcileUserPrompt(input, today) }]);
  }

  private async call<S extends z.ZodType>(
    system: string,
    schema: S,
    content: Anthropic.Beta.BetaContentBlockParam[],
  ): Promise<{ result: z.infer<S>; usage: TokenUsage }> {
    let message: Anthropic.Beta.BetaMessage;
    try {
      const stream = this.client.beta.messages.stream({
        model: this.model,
        max_tokens: 64000,
        // If a safety classifier declines, the API retries on its default fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        thinking: { type: "adaptive" },
        output_config: { effort: "high", format: betaZodOutputFormat(schema) },
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content }],
      });
      message = await stream.finalMessage();
    } catch (err) {
      if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new PermanentExtractionError(`Claude API rejected the request: ${err.message}`);
      }
      throw err; // rate limits, overload, network: let the workflow step retry
    }
    const usage = { input_tokens: message.usage.input_tokens ?? 0, output_tokens: message.usage.output_tokens ?? 0 };
    if (message.stop_reason === "refusal") {
      throw new PermanentExtractionError(
        `Claude declined to process this document${message.stop_details?.explanation ? `: ${message.stop_details.explanation}` : "."}`,
      );
    }
    if (message.stop_reason === "max_tokens") {
      throw new PermanentExtractionError("The extraction output was too long and was cut off. Split the document and retry.");
    }
    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new PermanentExtractionError("Claude returned output that was not valid JSON.");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new PermanentExtractionError(`Claude's output did not match the expected shape: ${parsed.error.message.slice(0, 500)}`);
    }
    return { result: parsed.data, usage };
  }
}

// ---------------------------------------------------------------------------------------------
// Fixture extractor: canned, clearly labeled results so the pipeline can be exercised locally
// without an API key. Enabled only with EXTRACTION_MODE=fixture.
// ---------------------------------------------------------------------------------------------

export const FIXTURE_FLAG = "FIXTURE DATA (EXTRACTION_MODE=fixture): not read from the document";

export class FixtureExtractor implements Extractor {
  readonly model = "fixture";
  readonly isFixture = true;

  async extractDocument(doc: ExtractorDocument): Promise<{ result: DocumentExtraction; usage: TokenUsage }> {
    const parsed = parseStandardFileName(doc.fileTitle);
    const docType = parsed?.docType ?? (/commence/i.test(doc.fileTitle) ? "Commencement Date Agreement" : /amend/i.test(doc.fileTitle) ? "Amendment" : "Lease");
    const base: DocumentExtraction = {
      document: {
        doc_type: docType,
        title: `${docType} (fixture)`,
        document_date: parsed?.date ?? null,
        document_date_basis: parsed ? "from file name (fixture)" : null,
        store_number_mentioned: doc.storeId,
        premises_address: null,
        landlord_entity: "Fixture Landlord LLC",
        tenant_entity: "PG1 Fixture Tenant LLC",
        execution: doc.kind === "docx" ? "unsigned" : "fully_executed",
        execution_note: "Fixture result.",
        is_draft: false,
        summary: `Fixture extraction for ${doc.fileTitle}. ${FIXTURE_FLAG}.`,
      },
      findings: [],
      rent_schedule: [],
      handwritten_dates: [],
      struck_through_terms: [],
      unreadable_pages: [],
      personal_id_numbers_present: false,
      personal_id_pages: [],
      issues: [],
    };
    if (docType === "Lease") {
      base.findings.push(
        { field: "landlord", value: "Fixture Landlord LLC", page: 1, page_note: null, quote: "Fixture Landlord LLC, a Delaware limited liability company (\"Landlord\")", note: null },
        { field: "sqft", value: "2400", page: 2, page_note: null, quote: "approximately 2,400 rentable square feet", note: null },
        { field: "term", value: "120 months from the Rent Commencement Date", page: 3, page_note: null, quote: "The Term shall be one hundred twenty (120) months from the Rent Commencement Date", note: null },
        { field: "options", value: "2 x 5 years", page: 31, page_note: "Rider 1", quote: "Tenant shall have two (2) options to extend the Term for five (5) years each", note: null },
        { field: "notice", value: "180 days prior to expiration", page: 31, page_note: "Rider 1", quote: "by written notice given at least one hundred eighty (180) days prior to the expiration of the Term", note: null },
        { field: "deposit", value: "$10,000", page: 4, page_note: null, quote: "Security Deposit: Ten Thousand Dollars ($10,000.00)", note: null },
      );
      base.rent_schedule.push(
        { period_label: "Years 1-5", start_date: null, end_date: null, annual_rent: 60000, monthly_rent: 5000, page: 4, quote: "Years 1-5: $60,000.00 per annum", note: null },
        { period_label: "Years 6-10", start_date: null, end_date: null, annual_rent: 66000, monthly_rent: 5500, page: 4, quote: "Years 6-10: $66,000.00 per annum", note: null },
      );
    } else if (docType === "Commencement Date Agreement") {
      base.findings.push(
        { field: "commencement", value: "2019-06-01", page: 1, page_note: null, quote: "the Rent Commencement Date is June 1, 2019", note: null },
        { field: "expiration", value: "2029-05-31", page: 1, page_note: null, quote: "the Term shall expire on May 31, 2029", note: null },
      );
      base.handwritten_dates.push({ page: 1, description: "Signature date handwritten (fixture)." });
    }
    return { result: base, usage: { input_tokens: 0, output_tokens: 0 } };
  }

  async reconcile(input: unknown, _today: string): Promise<{ result: Reconciliation; usage: TokenUsage }> {
    const docs = ((input as { documents?: FixtureDocInput[] }).documents ?? []).filter((d) => d.extraction);
    const lease = docs.find((d) => d.extraction!.document.doc_type === "Lease");
    const cda = docs.find((d) => d.extraction!.document.doc_type === "Commencement Date Agreement");
    const find = (d: FixtureDocInput | undefined, field: string) => d?.extraction!.findings.find((f) => f.field === field);
    const src = (d: FixtureDocInput | undefined, field: string) => {
      const f = find(d, field);
      return f && d ? { document_id: d.id, page: f.page, quote: f.quote } : null;
    };
    const commencement = find(cda, "commencement")?.value ?? null;
    const expiration = find(cda, "expiration")?.value ?? null;
    const result: Reconciliation = {
      location: {
        landlord: { value: find(lease, "landlord")?.value ?? null, source: src(lease, "landlord"), note: null },
        sqft: { value: lease ? 2400 : null, source: src(lease, "sqft"), note: null },
        address: { value: null, source: null, note: null },
        city: { value: null, source: null, note: null },
        state: { value: null, source: null, note: null },
        lease_commencement: { value: commencement, basis: commencement ? "stated" : "none", source: src(cda, "commencement"), basis_detail: null },
        lease_expiration: { value: expiration, basis: expiration ? "stated" : "none", source: src(cda, "expiration"), basis_detail: null },
        expiration_basis: expiration ? "Stated in document - Commencement Date Agreement" : "Gap - needs commencement letter",
        options: { value: find(lease, "options") ? "2 x 5 years remaining" : null, source: src(lease, "options"), note: null },
        notice_period: { value: find(lease, "notice")?.value ?? null, source: src(lease, "notice"), note: null },
        renewal_notice_deadline: expiration
          ? { value: addDays(expiration, -180), basis: "computed_expiration_minus_notice", source: src(lease, "notice"), basis_detail: `${expiration} minus 180 days` }
          : { value: null, basis: "none", source: null, basis_detail: null },
        base_rent_monthly: { value: lease ? 5500 : null, source: lease ? { document_id: lease.id, page: 4, quote: "Years 6-10: $66,000.00 per annum" } : null, note: "annual / 12" },
        base_rent_annual: { value: lease ? 66000 : null, source: lease ? { document_id: lease.id, page: 4, quote: "Years 6-10: $66,000.00 per annum" } : null, note: null },
        rent_note: lease ? "Years 6-10 at $66,000/yr (fixture)" : null,
        security_deposit: { value: find(lease, "deposit")?.value ?? null, source: src(lease, "deposit"), note: null },
      },
      data_flags: [FIXTURE_FLAG],
      lease_terms: docs.flatMap((d) =>
        d.extraction!.findings.map((f) => ({ field: f.field, value: f.value, document_id: d.id, page: f.page, quote: f.quote, note: f.note })),
      ),
      critical_date_notes: [
        { event_type: "Lease Expiration", action_note: "Fixture: confirm expiration against the commencement letter." },
        { event_type: "Renewal Notice Deadline", action_note: "Fixture: decide whether to exercise the next option." },
      ],
      rent_schedule: lease
        ? lease.extraction!.rent_schedule.map((r) => ({ ...r, document_id: lease.id, source_note: r.quote }))
        : [],
      links: {
        lease_document_id: lease?.id ?? null,
        amendment_document_ids_latest_first: docs.filter((d) => d.extraction!.document.doc_type === "Amendment").map((d) => d.id).reverse(),
        commencement_document_id: cda?.id ?? null,
      },
      cleanup: expiration
        ? []
        : [{ issue_type: "Missing commencement letter", priority: "High", document_id: lease?.id ?? null, detail: "Expiration is a formula; no commencement letter found (fixture).", suggested_action: "Upload the Commencement Date Agreement." }],
      report: {
        left_blank: expiration ? [] : [{ field: "lease_expiration", reason: "Formula only; no commencement letter (fixture)." }],
        mason_should_confirm: ["Fixture run: every value is canned test data."],
        summary: "Fixture reconciliation.",
      },
    };
    return { result, usage: { input_tokens: 0, output_tokens: 0 } };
  }
}

interface FixtureDocInput {
  id: number;
  extraction?: DocumentExtraction;
}
