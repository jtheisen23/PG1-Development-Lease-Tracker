import { describe, expect, it } from "vitest";
import { cellLink, mapWorkbook, parseHyperlinkFormula } from "../src/worker/importer";

describe("mapWorkbook", () => {
  const book = mapWorkbook({
    Locations: {
      headers: ["Store ID", "Location Name", "State", "Landlord", "SqFt", "Lease Commencement", "Lease Expiration", "Months Remaining", "Urgency", "Lease", "LC Expiration", "Mystery Column"],
      rows: [
        ["4012", "Nashville West", "TN", "Poplar LLC", "2,400", "2017-02-01", "1/31/2027", 1, "Critical", { url: "https://drive.google.com/file/d/abc", text: "4012 - Lease - 2016-11-15.pdf" }, "2027-01-31", "x"],
        ["4033", "Franklin", "TN", "Elm LLC", null, "May 2019", 46000, null, null, '=HYPERLINK("https://drive.google.com/file/d/def","Lease")', null, null],
        [null, null, null, null, null, null, null, null, null, null, null, null],
      ],
    },
    "Lease Terms": {
      headers: ["Store ID", "Field", "Value", "Page", "Quote"],
      rows: [["4012", "Guarantor", "John Doe, SSN 123-45-6789", "44", "Guaranty"]],
    },
    "Mason Cleanup": {
      headers: ["Store ID", "Issue Type", "Priority", "Detail", "Status"],
      rows: [["4012", "", "urgent", "Find the commencement letter", "done"], ["4033", "Missing commencement letter", "nonsense", "x", ""]],
    },
    Alerts: { headers: ["Store ID"], rows: [["4012"]] },
    Pipeline: { headers: ["Deal", "Stage", ""], rows: [["6125 Murfreesboro", "LOI", "extra"], ["", "", ""]] },
  });

  it("maps Locations by header name and skips computed columns", () => {
    const [a, b] = book.tables.locations;
    expect(book.tables.locations).toHaveLength(2);
    expect(a).toMatchObject({ store_id: "4012", landlord: "Poplar LLC", sqft: 2400, lease_commencement: "2017-02-01", lease_expiration: "2027-01-31" });
    expect(a).not.toHaveProperty("months_remaining");
    expect(a).not.toHaveProperty("urgency");
    expect(a.lease_url).toBe("https://drive.google.com/file/d/abc");
    expect(a.lease_label).toBe("4012 - Lease - 2016-11-15.pdf");
    expect(b.lease_url).toBe("https://drive.google.com/file/d/def");
    // The one-time import is the only place the retired LC columns are written.
    expect(a.lc_expiration).toBe("2027-01-31");
  });

  it("leaves incomplete or unformatted dates blank and says so", () => {
    const b = book.tables.locations[1];
    expect(b.lease_commencement).toBeNull();
    expect(b.lease_expiration).toBeNull();
    expect(book.warnings.join("\n")).toContain('"May 2019"');
    expect(book.warnings.join("\n")).toContain("is a number, not a date");
    expect(book.warnings.join("\n")).toContain('"Mystery Column"');
  });

  it("redacts personal ID numbers on the way in", () => {
    expect(JSON.stringify(book.tables.lease_terms)).not.toContain("6789");
    expect(book.redactions).toBe(1);
  });

  it("normalizes cleanup priority and status", () => {
    expect(book.tables.cleanup[0]).toMatchObject({ priority: "URGENT", status: "Done", issue_type: "Other" });
    expect(book.tables.cleanup[1]).toMatchObject({ priority: "Medium", status: "Open" });
  });

  it("skips Alerts and keeps other tabs as generic tabs", () => {
    expect(book.sheetsUsed.Alerts).toContain("skipped");
    expect(book.generic).toEqual([{ tab: "Pipeline", columns: ["Deal", "Stage", "column_3"], rows: [{ Deal: "6125 Murfreesboro", Stage: "LOI", column_3: "extra" }] }]);
  });

  it("reads a header that has a section label before a colon", () => {
    const labelled = mapWorkbook({
      Locations: {
        headers: ["store_id", "LC cross-check (retired): lc_expiration", "lc_notice_deadline", "Notes: misc"],
        rows: [["4012", "2032-01-31", "2031-07-31", "x"]],
      },
    });
    expect(labelled.tables.locations[0]).toMatchObject({ store_id: "4012", lc_expiration: "2032-01-31", lc_notice_deadline: "2031-07-31" });
    expect(labelled.warnings.join("\n")).not.toContain("lc_expiration");
    expect(labelled.warnings.join("\n")).toContain('"Notes: misc"');
  });
});

describe("links", () => {
  it("parses HYPERLINK formulas and plain URLs", () => {
    expect(parseHyperlinkFormula('=HYPERLINK("https://x.test/a";"A")')).toEqual({ url: "https://x.test/a", label: "A" });
    expect(parseHyperlinkFormula("not a link")).toBeNull();
    expect(cellLink("https://x.test/b")).toEqual({ url: "https://x.test/b", label: null });
    expect(cellLink("Lease.pdf")).toEqual({ url: null, label: "Lease.pdf" });
  });
});
