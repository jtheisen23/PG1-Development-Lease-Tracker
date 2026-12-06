import type { Role, Urgency } from "./constants";

export interface LocationRow {
  store_id: string;
  location_name: string | null;
  state: string | null;
  city: string | null;
  address: string | null;
  portfolio_status: string | null;
  landlord: string | null;
  sqft: number | null;
  lease_commencement: string | null;
  lease_expiration: string | null;
  expiration_basis: string | null;
  options: string | null;
  notice_period: string | null;
  renewal_notice_deadline: string | null;
  base_rent_monthly: number | null;
  base_rent_annual: number | null;
  rent_note: string | null;
  security_deposit: string | null;
  data_flags: string | null;
  review_status: string | null;
  lease_url: string | null;
  lease_label: string | null;
  amendment_url: string | null;
  amendment_label: string | null;
  commencement_url: string | null;
  commencement_label: string | null;
  drive_folder_url: string | null;
  drive_folder_label: string | null;
  lc_expiration: string | null;
  lc_notice_deadline: string | null;
  lc_rent_monthly: string | null;
  lc_conflicts: string | null;
  verified_by: string | null;
  verified_at: string | null;
  sort_order: number | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

/** Values the sheet computed with formulas; the app computes them on every read. */
export interface LocationComputed {
  months_remaining: number | null;
  days_to_notice: number | null;
  days_to_expiration: number | null;
  urgency: Urgency;
}

export type LocationView = LocationRow & LocationComputed;

export interface LeaseTermRow {
  id: number;
  store_id: string;
  field: string;
  value: string | null;
  page: string | null;
  quote: string | null;
  source_file: string | null;
  source_link: string | null;
  document_id: number | null;
  extracted_on: string | null;
  reviewed: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CriticalDateRow {
  event_id: string;
  store_id: string;
  location_name: string | null;
  event_type: string;
  event_date: string | null;
  notice_period: string | null;
  verification: string | null;
  landlord: string | null;
  source: string | null;
  action_note: string | null;
  status: "Open" | "Resolved";
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  document_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface CriticalDateComputed {
  days_until: number | null;
  urgency: Urgency;
}
export type CriticalDateView = CriticalDateRow & CriticalDateComputed;

export interface RentRow {
  rent_id: string;
  store_id: string;
  location_name: string | null;
  period_label: string | null;
  period_start: string | null;
  period_end: string | null;
  annual_rent: number | null;
  monthly_rent: number | null;
  source_document: string | null;
  page: string | null;
  source_note: string | null;
  verified: string | null;
  verified_by: string | null;
  verified_at: string | null;
  document_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentRow {
  id: number;
  store_id: string;
  category: string | null;
  file_title: string;
  link: string | null;
  file_id: string | null;
  type: string | null;
  notes: string | null;
  doc_type: string | null;
  doc_date: string | null;
  execution: string | null;
  is_draft: number;
  original_filename: string | null;
  r2_key: string | null;
  size_bytes: number | null;
  content_type: string | null;
  extraction_status: "none" | "queued" | "running" | "done" | "error";
  extraction_json: string | null;
  extraction_error: string | null;
  extraction_model: string | null;
  extracted_at: string | null;
  uploaded_by: string | null;
  uploaded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CleanupRow {
  id: number;
  store_id: string | null;
  issue_type: string;
  priority: "URGENT" | "High" | "Medium" | "Low";
  file_title: string | null;
  link: string | null;
  detail: string | null;
  suggested_action: string | null;
  status: "Open" | "In progress" | "Done";
  document_id: number | null;
  source: string;
  run_id: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

export interface CleanupView extends CleanupRow {
  /** URGENT when the store's notice deadline or expiration is within 180 days or passed. */
  effective_priority: CleanupRow["priority"];
}

export interface ExtractionRunRow {
  id: number;
  store_id: string;
  status: "queued" | "running" | "done" | "error";
  step: string | null;
  trigger_document_ids: string | null;
  force_reextract: number;
  workflow_id: string | null;
  report_json: string | null;
  error: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  created_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface AuditRow {
  id: number;
  at: string;
  actor: string | null;
  actor_type: "user" | "ai" | "import" | "system";
  entity: string;
  entity_id: string | null;
  store_id: string | null;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  note: string | null;
  run_id: number | null;
}

export interface ExclusionRow {
  store_id: string;
  kind: "excluded" | "terminated" | "pipeline_only";
  note: string | null;
}

export interface SessionUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  must_change_password: boolean;
}

/** What an extraction run reports back, mirroring "After writing, list: ..." in the script. */
export interface RunReport {
  fields_updated: string[];
  left_blank: { field: string; reason: string }[];
  cleanup_added: { issue_type: string; priority: string; detail: string }[];
  mason_should_confirm: string[];
  kept_existing: string[];
  conflicts: string[];
  documents: { id: number; file_title: string; status: string; note?: string }[];
  review_status_changed: boolean;
  summary: string;
}
