// The tracker rules are enforced in code after Claude answers. These tests feed the apply step
// model output that breaks the rules and check what actually lands in the tracker.

import { beforeEach, describe, expect, it } from "vitest";
import { applyReconciliation, deadlineFromNotice, type ApplyContext } from "../src/worker/extraction/apply";
import type { DocumentExtraction, Reconciliation } from "../src/worker/extraction/schemas";
import type { CleanupRow, CriticalDateRow, DocumentRow, LeaseTermRow, LocationRow } from "../src/shared/types";
import { makeD1 } from "./helpers/d1";

const TODAY = "2026-12-05";
type Src = { document_id: number; page: number | null; quote: string } | null;
const T = (value: string | null = null, source: Src = null) => ({ value, source, note: null });
const N = (value: number | null = null, source: Src = null) => ({ value, source, note: null });
const D = (value: string | null = null, basis: "stated" | "computed_commencement_plus_term" | "computed_expiration_minus_notice" | "none" = "none", source: Src = null, basis_detail: string | null = null) => ({
  value,
  basis,
  source,
  basis_detail,
});

function recon(loc: Partial<Reconciliation["location"]> = {}, rest: Partial<Reconciliation> = {}): Reconciliation {
  return {
    location: {
      landlord: T(),
      sqft: N(),
      address: T(),
      city: T(),
      state: T(),
      lease_commencement: D(),
      lease_expiration: D(),
      expiration_basis: "Gap - needs commencement letter",
      options: T(),
      notice_period: T(),
      renewal_notice_deadline: D(),
      base_rent_monthly: N(),
      base_rent_annual: N(),
      rent_note: null,
      security_deposit: T(),
      ...loc,
    },
    data_flags: [],
    lease_terms: [],
    critical_date_notes: [],
    rent_schedule: [],
    links: { lease_document_id: null, amendment_document_ids_latest_first: [], commencement_document_id: null },
    cleanup: [],
    report: { left_blank: [], mason_should_confirm: [], summary: "test" },
    ...rest,
  };
}

function extraction(over: Partial<DocumentExtraction> = {}): DocumentExtraction {
  return {
    document: {
      doc_type: "Lease",
      title: "Lease",
      document_date: "2016-11-15",
      document_date_basis: "signature page",
      store_number_mentioned: null,
      premises_address: null,
      landlord_entity: null,
      tenant_entity: null,
      execution: "fully_executed",
      execution_note: "",
      is_draft: false,
      summary: "",
    },
    findings: [],
    rent_schedule: [],
    handwritten_dates: [],
    struck_through_terms: [],
    unreadable_pages: [],
    personal_id_numbers_present: false,
    personal_id_pages: [],
    issues: [],
    ...over,
  };
}

let db: D1Database;
let docs: DocumentRow[];

async function addDoc(storeId: string, title: string, docType: string, category: string): Promise<DocumentRow> {
  const r = await db
    .prepare("INSERT INTO documents (store_id, category, file_title, doc_type, r2_key, original_filename, extraction_status) VALUES (?, ?, ?, ?, ?, ?, 'done')")
    .bind(storeId, category, title, docType, `stores/${storeId}/${title}`, title)
    .run();
  return (await db.prepare("SELECT * FROM documents WHERE id = ?").bind(r.meta.last_row_id).first<DocumentRow>())!;
}

function ctx(storeId = "T1", extra: Partial<ApplyContext> = {}): ApplyContext {
  return {
    db,
    storeId,
    runId: 1,
    today: TODAY,
    actor: "AI extraction",
    documents: docs.filter((d) => d.store_id === storeId),
    extractions: new Map(docs.map((d) => [d.id, extraction()])),
    ...extra,
  };
}

const getLoc = () => db.prepare("SELECT * FROM locations WHERE store_id = 'T1'").first<LocationRow>();
const getDates = async () => (await db.prepare("SELECT * FROM critical_dates WHERE store_id = 'T1' ORDER BY event_type").all<CriticalDateRow>()).results;
const getCleanup = async () => (await db.prepare("SELECT * FROM cleanup WHERE store_id = 'T1'").all<CleanupRow>()).results;

beforeEach(async () => {
  db = makeD1().d1;
  docs = [];
  docs.push(await addDoc("T1", "T1 - Lease - 2016-11-15.pdf", "Lease", "lease"));
  docs.push(await addDoc("T1", "T1 - Commencement Date Agreement - 2017-02-10.pdf", "Commencement Date Agreement", "commencement"));
});

describe("deadlineFromNotice", () => {
  it("subtracts the notice period and takes the latest date of a window", () => {
    expect(deadlineFromNotice("2029-05-31", "not less than one hundred eighty (180) days prior")).toBe("2028-12-02");
    expect(deadlineFromNotice("2029-05-31", "six (6) months before expiration")).toBe("2028-11-30");
    expect(deadlineFromNotice("2029-05-31", "no earlier than 365 days and no later than 180 days")).toBe("2028-12-02");
    expect(deadlineFromNotice("2029-05-31", "within 30 business days")).toBeNull();
    expect(deadlineFromNotice("2029-05-31", "timely notice")).toBeNull();
  });
});

describe("applyReconciliation", () => {
  it("writes cited values, computes the notice deadline and creates verified Critical Dates", async () => {
    const [lease, comm] = docs;
    const report = await applyReconciliation(
      ctx(),
      recon({
        landlord: T("Poplar Retail Partners LLC", { document_id: lease.id, page: 1, quote: "Poplar Retail Partners LLC (Landlord)" }),
        lease_commencement: D("2017-02-01", "stated", { document_id: comm.id, page: 1, quote: "Commencement Date is February 1, 2017" }),
        lease_expiration: D("2027-01-31", "stated", { document_id: comm.id, page: 1, quote: "expires January 31, 2027" }),
        expiration_basis: "Stated in document - Commencement Date Agreement",
        notice_period: T("180 days prior to expiration", { document_id: lease.id, page: 27, quote: "one hundred eighty (180) days prior" }),
        // Wrong arithmetic from the model: the code recomputes it.
        renewal_notice_deadline: D("2026-08-01", "computed_expiration_minus_notice", { document_id: lease.id, page: 27, quote: "one hundred eighty (180) days prior" }, "2027-01-31 minus 180 days"),
      }),
    );
    const loc = (await getLoc())!;
    expect(loc.landlord).toBe("Poplar Retail Partners LLC");
    expect(loc.lease_expiration).toBe("2027-01-31");
    expect(loc.renewal_notice_deadline).toBe("2026-08-04");
    expect(loc.review_status).toBe("AI-extracted, pending Mason review");
    expect(loc.lc_expiration).toBeNull();
    const dates = await getDates();
    expect(dates.map((d) => [d.event_type, d.event_date, d.verification])).toEqual([
      ["Lease Expiration", "2027-01-31", "Document (verified source)"],
      ["Renewal Notice Deadline", "2026-08-04", "Document (verified source)"],
    ]);
    expect(dates.some((d) => d.event_type.startsWith("LC-only"))).toBe(false);
    expect(report.fields_updated.join(" ")).toContain("renewal_notice_deadline");
  });

  it("refuses values without a citation to this store's documents", async () => {
    const report = await applyReconciliation(
      ctx(),
      recon({
        landlord: T("Uncited Landlord LLC", null),
        sqft: N(2400, { document_id: 9999, page: 2, quote: "2,400 square feet" }),
      }),
    );
    const loc = (await getLoc())!;
    expect(loc.landlord).toBeNull();
    expect(loc.sqft).toBeNull();
    expect(report.left_blank.map((b) => b.field)).toEqual(expect.arrayContaining(["landlord", "sqft"]));
  });

  it("only accepts a commencement date that the document states", async () => {
    const [lease] = docs;
    await applyReconciliation(ctx(), recon({ lease_commencement: D("2017-02-01", "computed_commencement_plus_term", { document_id: lease.id, page: 2, quote: "term of ten years" }) }));
    expect((await getLoc())!.lease_commencement).toBeNull();
  });

  it("computes expiration only from a stated commencement plus a stated term", async () => {
    const [lease, comm] = docs;
    // Commencement not stated: computed expiration is rejected and the store is a Gap.
    await applyReconciliation(
      ctx(),
      recon({ lease_expiration: D("2027-01-31", "computed_commencement_plus_term", { document_id: lease.id, page: 2, quote: "ten (10) years" }, "2017-02-01 + 10 years") }),
    );
    let loc = (await getLoc())!;
    expect(loc.lease_expiration).toBeNull();
    expect(loc.expiration_basis).toBe("Gap - needs commencement letter");
    expect((await getCleanup()).some((c) => c.issue_type === "Missing commencement letter")).toBe(true);

    // With a stated commencement the same computation is accepted.
    await applyReconciliation(
      ctx(),
      recon({
        lease_commencement: D("2017-02-01", "stated", { document_id: comm.id, page: 1, quote: "February 1, 2017" }),
        lease_expiration: D("2027-01-31", "computed_commencement_plus_term", { document_id: lease.id, page: 2, quote: "ten (10) years" }, "2017-02-01 + 10 years"),
        expiration_basis: "Computed: 2017-02-01 + 10 years (Lease)",
      }),
    );
    loc = (await getLoc())!;
    expect(loc.lease_expiration).toBe("2027-01-31");
    expect(loc.expiration_basis).toContain("Computed");
  });

  it("never blanks a value that is already filled", async () => {
    await db.prepare("INSERT INTO locations (store_id, landlord, lease_expiration, expiration_basis) VALUES ('T1', 'Existing LLC', '2027-01-31', 'Stated in document - Lease')").run();
    const report = await applyReconciliation(ctx(), recon({}));
    const loc = (await getLoc())!;
    expect(loc.landlord).toBe("Existing LLC");
    expect(loc.lease_expiration).toBe("2027-01-31");
    expect(loc.expiration_basis).toBe("Stated in document - Lease");
    expect(report.kept_existing.join(" ")).toContain("landlord");
  });

  it("refuses excluded, terminated and pipeline-only stores", async () => {
    for (const id of ["4069", "4081", "6125"]) {
      await expect(applyReconciliation({ ...ctx(id), documents: [] }, recon())).rejects.toThrow();
      expect(await db.prepare("SELECT 1 FROM locations WHERE store_id = ?").bind(id).first()).toBeNull();
    }
  });

  it("redacts personal ID numbers and logs a Sensitive data cleanup row", async () => {
    const [lease] = docs;
    const x = extraction({ personal_id_numbers_present: true, personal_id_pages: [44] });
    await applyReconciliation(
      ctx("T1", { extractions: new Map([[lease.id, x]]) }),
      recon(
        { landlord: T("Poplar LLC", { document_id: lease.id, page: 1, quote: "Poplar LLC" }) },
        { lease_terms: [{ field: "guarantor", value: "J. Smith, SSN 123-45-6789", document_id: lease.id, page: 44, quote: "Guarantor SSN 123-45-6789", note: null }] },
      ),
    );
    const terms = (await db.prepare("SELECT * FROM lease_terms WHERE store_id = 'T1'").all<LeaseTermRow>()).results;
    expect(JSON.stringify(terms)).not.toContain("6789");
    const cleanup = await getCleanup();
    expect(cleanup.some((c) => c.issue_type === "Sensitive data")).toBe(true);
    expect(JSON.stringify(cleanup)).not.toContain("6789");
  });

  it("flags handwritten dates and unreadable pages for Mason", async () => {
    const [lease] = docs;
    const x = extraction({ handwritten_dates: [{ page: 3, description: "Commencement date written in by hand" }], unreadable_pages: [{ page: 12, description: "Scan too faint" }] });
    await applyReconciliation(ctx("T1", { extractions: new Map([[lease.id, x]]) }), recon());
    const types = (await getCleanup()).map((c) => c.issue_type);
    expect(types).toEqual(expect.arrayContaining(["Handwritten dates - confirm", "Unreadable page - read PDF"]));
  });

  it("does not duplicate open cleanup rows on a second run", async () => {
    await applyReconciliation(ctx(), recon());
    await applyReconciliation(ctx(), recon());
    const missing = (await getCleanup()).filter((c) => c.issue_type === "Missing commencement letter");
    expect(missing).toHaveLength(1);
  });

  it("moves the open Critical Dates row when a later amendment changes the expiration", async () => {
    const [lease, comm] = docs;
    const base = {
      lease_commencement: D("2017-02-01", "stated" as const, { document_id: comm.id, page: 1, quote: "February 1, 2017" }),
      lease_expiration: D("2027-01-31", "stated" as const, { document_id: comm.id, page: 1, quote: "January 31, 2027" }),
      expiration_basis: "Stated in document - Commencement Date Agreement",
    };
    await applyReconciliation(ctx(), recon(base));
    const amendment = await addDoc("T1", "T1 - Amendment - 2026-06-01.pdf", "Amendment", "amendment");
    docs.push(amendment);
    await applyReconciliation(
      ctx(),
      recon({ ...base, lease_expiration: D("2032-01-31", "stated", { document_id: amendment.id, page: 1, quote: "extended through January 31, 2032" }), expiration_basis: "Stated in document - Amendment" }),
    );
    expect((await getLoc())!.lease_expiration).toBe("2032-01-31");
    const exp = (await getDates()).filter((d) => d.event_type === "Lease Expiration");
    expect(exp).toHaveLength(1);
    expect(exp[0].event_date).toBe("2032-01-31");
    void lease;
  });
});
