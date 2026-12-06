import { describe, expect, it } from "vitest";
import { alertBucket, computeCriticalDate, computeLocation, effectivePriority, isAlert, isDocumentVerified, urgencyForDays } from "../src/shared/computed";
import { addDays, addMonths, daysBetween, monthsBetween, normalizeDate, todayIn } from "../src/shared/dates";
import { followsConvention, parseStandardFileName, standardFileName } from "../src/shared/naming";
import { redactDeep, redactSensitive, scanSensitive } from "../src/shared/sensitive";
import type { CriticalDateRow, LocationRow } from "../src/shared/types";

const loc = (over: Partial<LocationRow>): LocationRow => ({ store_id: "T1", lease_expiration: null, renewal_notice_deadline: null, ...over }) as LocationRow;
const cd = (over: Partial<CriticalDateRow>): CriticalDateRow =>
  ({ event_id: "x", store_id: "T1", event_type: "Lease Expiration", event_date: null, verification: "Document (verified source)", status: "Open", ...over }) as CriticalDateRow;

describe("dates", () => {
  it("uses Eastern time for today", () => {
    // 03:30 UTC on Dec 6 is still Dec 5 in New York.
    expect(todayIn("America/New_York", new Date("2026-12-06T03:30:00Z"))).toBe("2026-12-05");
    expect(todayIn("America/New_York", new Date("2026-12-06T05:30:00Z"))).toBe("2026-12-06");
  });
  it("counts days and whole months like the sheet formulas", () => {
    expect(daysBetween("2026-12-05", "2027-01-31")).toBe(57);
    expect(daysBetween("2026-12-05", "2026-08-04")).toBe(-123);
    expect(monthsBetween("2026-12-05", "2027-01-31")).toBe(1);
    expect(monthsBetween("2026-12-05", "2026-12-31")).toBe(0);
    expect(monthsBetween("2027-01-31", "2026-12-05")).toBe(-1);
  });
  it("adds days and clamps months", () => {
    expect(addDays("2029-05-31", -180)).toBe("2028-12-02");
    expect(addMonths("2019-06-01", 120)).toBe("2029-06-01");
    expect(addMonths("2024-08-31", 6)).toBe("2025-02-28");
  });
  it("normalizes dates and refuses incomplete ones", () => {
    expect(normalizeDate("5/31/2029")).toBe("2029-05-31");
    expect(normalizeDate("May 31, 2029")).toBe("2029-05-31");
    expect(normalizeDate("2029-05-31")).toBe("2029-05-31");
    expect(normalizeDate("May 2029")).toBeNull();
    expect(normalizeDate("31st May 2029")).toBe("2029-05-31");
    expect(normalizeDate("June 1st, 2019")).toBe("2019-06-01");
    expect(normalizeDate("")).toBeNull();
  });
});

describe("urgency", () => {
  it("buckets days per the script", () => {
    expect(urgencyForDays(-5)).toBe("Critical");
    expect(urgencyForDays(60)).toBe("Critical");
    expect(urgencyForDays(61)).toBe("Watch");
    expect(urgencyForDays(180)).toBe("Watch");
    expect(urgencyForDays(181)).toBe("Monitor");
    expect(urgencyForDays(365)).toBe("Monitor");
    expect(urgencyForDays(366)).toBe("Longer");
    expect(urgencyForDays(null)).toBe("Gap");
  });
  it("uses the nearer of notice deadline and expiration", () => {
    const c = computeLocation(loc({ lease_expiration: "2028-05-31", renewal_notice_deadline: "2027-01-15" }), "2026-12-05");
    expect(c.days_to_notice).toBe(41);
    expect(c.urgency).toBe("Critical");
    expect(computeLocation(loc({}), "2026-12-05").urgency).toBe("Gap");
  });
});

describe("alerts", () => {
  const today = "2026-12-05";
  it("include verified expirations and notice deadlines within 180 days, passed included", () => {
    expect(isAlert(computeCriticalDate(cd({ event_date: "2027-01-31" }), today))).toBe(true);
    expect(isAlert(computeCriticalDate(cd({ event_type: "Renewal Notice Deadline", event_date: "2026-08-04" }), today))).toBe(true);
    expect(isAlert(computeCriticalDate(cd({ event_date: "2027-06-04" }), today))).toBe(false); // 181 days
  });
  it("exclude LeaseCake-only, unverified and resolved rows", () => {
    expect(isAlert(computeCriticalDate(cd({ event_type: "LC-only Notice Deadline (unverified)", event_date: "2027-01-01" }), today))).toBe(false);
    expect(isAlert(computeCriticalDate(cd({ verification: "LeaseCake (unverified)", event_date: "2027-01-01" }), today))).toBe(false);
    expect(isAlert(computeCriticalDate(cd({ verification: "Unverified (entered on Locations, no source yet)", event_date: "2027-01-01" }), today))).toBe(false);
    expect(isAlert(computeCriticalDate(cd({ status: "Resolved", event_date: "2027-01-01" }), today))).toBe(false);
    expect(isDocumentVerified({ verification: "Drive (verified source)", event_type: "Lease Expiration" })).toBe(true);
  });
  it("buckets", () => {
    expect(alertBucket(-1)).toBe("Passed");
    expect(alertBucket(0)).toBe("Critical");
    expect(alertBucket(60)).toBe("Critical");
    expect(alertBucket(61)).toBe("Watch");
  });
});

describe("cleanup priority", () => {
  it("is URGENT when the store's dates are within 180 days or passed", () => {
    const near = computeLocation(loc({ lease_expiration: "2027-03-01" }), "2026-12-05");
    const far = computeLocation(loc({ lease_expiration: "2029-03-01" }), "2026-12-05");
    const passed = computeLocation(loc({ renewal_notice_deadline: "2026-01-01", lease_expiration: "2030-01-01" }), "2026-12-05");
    expect(effectivePriority("Low", "Open", near)).toBe("URGENT");
    expect(effectivePriority("Low", "In progress", passed)).toBe("URGENT");
    expect(effectivePriority("Low", "Done", near)).toBe("Low");
    expect(effectivePriority("Medium", "Open", far)).toBe("Medium");
    expect(effectivePriority("High", "Open", undefined)).toBe("High");
  });
});

describe("personal ID numbers", () => {
  it("finds and redacts SSNs and ID numbers", () => {
    expect(scanSensitive("Guarantor SSN 123-45-6789").found).toBe(true);
    expect(scanSensitive("Driver's License No. D1234567").found).toBe(true);
    expect(scanSensitive("Suite 123, rent $4,500, phone 615-555-1212").found).toBe(false);
    expect(redactSensitive("SSN: 123-45-6789 on file").text).not.toContain("6789");
    const { value, redacted } = redactDeep({ a: ["ok", "ssn 123 45 6789"], b: { c: "Landlord EIN 12-3456789" } });
    expect(redacted).toBe(true);
    expect(JSON.stringify(value)).not.toContain("45 6789");
    // A business tax ID (EIN) is not a personal ID number and is kept.
    expect(JSON.stringify(value)).toContain("12-3456789");
  });
});

describe("file naming", () => {
  it("builds and parses '<store #> - <DocType> - <YYYY-MM-DD>.pdf'", () => {
    expect(standardFileName("4012", "Amendment", "2023-03-01", ".PDF")).toBe("4012 - Amendment - 2023-03-01.pdf");
    expect(parseStandardFileName("4012 - Amendment - 2023-03-01.pdf")).toMatchObject({ storeId: "4012", docType: "Amendment", date: "2023-03-01" });
    expect(parseStandardFileName("4012 - Amendment - 2023-02-30.pdf")).toBeNull();
    expect(followsConvention("4012 - Lease - 2016-11-15.pdf", "4012")).toBe(true);
    expect(followsConvention("Lease final FINAL.pdf", "4012")).toBe(false);
  });
});
