// Locations columns A–AF, in sheet order. Used by the Locations grid and the Excel export.

export type ColKind = "text" | "long" | "date" | "number" | "money" | "formula" | "link" | "review" | "urgency" | "retired" | "select";

export interface LocationCol {
  letter: string;
  key: string;
  header: string;
  kind: ColKind;
  /** For links: the label field. */
  labelKey?: string;
  key_view?: boolean;
  options?: "portfolio_statuses";
}

export const LOCATION_COLUMNS: LocationCol[] = [
  { letter: "A", key: "store_id", header: "store_id", kind: "text", key_view: true },
  { letter: "B", key: "location_name", header: "location_name", kind: "text", key_view: true },
  { letter: "C", key: "state", header: "state", kind: "text", key_view: true },
  { letter: "D", key: "city", header: "city", kind: "text" },
  { letter: "E", key: "address", header: "address", kind: "long" },
  { letter: "F", key: "portfolio_status", header: "portfolio_status", kind: "select", options: "portfolio_statuses" },
  { letter: "G", key: "landlord", header: "landlord", kind: "long", key_view: true },
  { letter: "H", key: "sqft", header: "sqft", kind: "number" },
  { letter: "I", key: "lease_commencement", header: "lease_commencement", kind: "date" },
  { letter: "J", key: "lease_expiration", header: "lease_expiration", kind: "date", key_view: true },
  { letter: "K", key: "expiration_basis", header: "expiration_basis", kind: "long" },
  { letter: "L", key: "months_remaining", header: "months_remaining", kind: "formula", key_view: true },
  { letter: "M", key: "options", header: "options", kind: "long" },
  { letter: "N", key: "notice_period", header: "notice_period", kind: "long" },
  { letter: "O", key: "renewal_notice_deadline", header: "renewal_notice_deadline", kind: "date", key_view: true },
  { letter: "P", key: "days_to_notice", header: "days_to_notice", kind: "formula", key_view: true },
  { letter: "Q", key: "days_to_expiration", header: "days_to_expiration", kind: "formula", key_view: true },
  { letter: "R", key: "urgency", header: "urgency", kind: "urgency", key_view: true },
  { letter: "S", key: "base_rent_monthly", header: "base_rent_monthly", kind: "money", key_view: true },
  { letter: "T", key: "base_rent_annual", header: "base_rent_annual", kind: "money" },
  { letter: "U", key: "rent_note", header: "rent_note", kind: "long" },
  { letter: "V", key: "security_deposit", header: "security_deposit", kind: "text" },
  { letter: "W", key: "data_flags", header: "data_flags", kind: "long" },
  { letter: "X", key: "review_status", header: "review_status", kind: "review", key_view: true },
  { letter: "Y", key: "lease_url", header: "Lease", kind: "link", labelKey: "lease_label" },
  { letter: "Z", key: "amendment_url", header: "Amendments", kind: "link", labelKey: "amendment_label" },
  { letter: "AA", key: "commencement_url", header: "Commencement Letter", kind: "link", labelKey: "commencement_label" },
  { letter: "AB", key: "drive_folder_url", header: "drive_folder", kind: "link", labelKey: "drive_folder_label" },
  { letter: "AC", key: "lc_expiration", header: "lc_expiration", kind: "retired" },
  { letter: "AD", key: "lc_notice_deadline", header: "lc_notice_deadline", kind: "retired" },
  { letter: "AE", key: "lc_rent_monthly", header: "lc_rent_monthly", kind: "retired" },
  { letter: "AF", key: "lc_conflicts", header: "lc_conflicts", kind: "retired" },
];

export const FIELD_LABELS: Record<string, string> = {
  location_name: "Location name",
  state: "State",
  city: "City",
  address: "Address",
  portfolio_status: "Portfolio status",
  landlord: "Landlord",
  sqft: "Square feet",
  lease_commencement: "Lease commencement",
  lease_expiration: "Lease expiration",
  expiration_basis: "Expiration basis",
  options: "Renewal options",
  notice_period: "Notice period",
  renewal_notice_deadline: "Renewal notice deadline",
  base_rent_monthly: "Base rent (monthly)",
  base_rent_annual: "Base rent (annual)",
  rent_note: "Rent note",
  security_deposit: "Security deposit",
  data_flags: "Data flags",
};

/** Which Lease Terms field supports which Locations field (for showing the page + quote beside it). */
export const TERM_FOR_FIELD: Record<string, string[]> = {
  landlord: ["landlord"],
  sqft: ["sqft"],
  lease_commencement: ["commencement"],
  lease_expiration: ["expiration"],
  options: ["options"],
  notice_period: ["notice"],
  renewal_notice_deadline: ["notice_deadline"],
  base_rent_monthly: ["rent_monthly"],
  security_deposit: ["deposit"],
  address: ["address", "premises_address"],
};
