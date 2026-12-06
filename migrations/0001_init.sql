-- PG1 Development & Lease Tracker schema.
-- Tables mirror the tabs of the original Google Sheet tracker ("Jeremy Claude Script — PG1 Lease Tracker").
-- Formula columns from the sheet (months_remaining, days_to_notice, days_to_expiration, urgency,
-- days_until, Alerts) are NOT stored: the app computes them live from today's date in America/New_York.

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin', 'reviewer', 'editor', 'viewer')),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Locations tab: one row per store (columns A–AF of the sheet).
CREATE TABLE locations (
  store_id TEXT PRIMARY KEY,                -- A (keep letter suffixes, e.g. 3122A)
  location_name TEXT,                       -- B
  state TEXT,                               -- C
  city TEXT,                                -- D
  address TEXT,                             -- E
  portfolio_status TEXT,                    -- F
  landlord TEXT,                            -- G
  sqft REAL,                                -- H
  lease_commencement TEXT,                  -- I  (YYYY-MM-DD)
  lease_expiration TEXT,                    -- J  (YYYY-MM-DD)
  expiration_basis TEXT,                    -- K
  -- L months_remaining: computed
  options TEXT,                             -- M
  notice_period TEXT,                       -- N
  renewal_notice_deadline TEXT,             -- O  (YYYY-MM-DD)
  -- P days_to_notice, Q days_to_expiration, R urgency: computed
  base_rent_monthly REAL,                   -- S
  base_rent_annual REAL,                    -- T
  rent_note TEXT,                           -- U
  security_deposit TEXT,                    -- V
  data_flags TEXT,                          -- W
  review_status TEXT,                       -- X
  lease_url TEXT, lease_label TEXT,                     -- Y
  amendment_url TEXT, amendment_label TEXT,             -- Z
  commencement_url TEXT, commencement_label TEXT,       -- AA
  drive_folder_url TEXT, drive_folder_label TEXT,       -- AB
  lc_expiration TEXT,                       -- AC  retired LeaseCake cross-check (read-only)
  lc_notice_deadline TEXT,                  -- AD  retired
  lc_rent_monthly TEXT,                     -- AE  retired
  lc_conflicts TEXT,                        -- AF  retired
  verified_by TEXT,
  verified_at TEXT,
  sort_order INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);

-- Lease Terms tab: one row per extracted field, per store, with its citation.
CREATE TABLE lease_terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT,
  page TEXT,
  quote TEXT,
  source_file TEXT,
  source_link TEXT,
  document_id INTEGER,
  extracted_on TEXT,
  reviewed TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX lease_terms_store_field ON lease_terms(store_id, field);

-- Critical Dates tab: one row per event. Alerts is a live filter of this table.
CREATE TABLE critical_dates (
  event_id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  location_name TEXT,
  event_type TEXT NOT NULL,
  event_date TEXT,
  notice_period TEXT,
  verification TEXT,
  landlord TEXT,
  source TEXT,
  action_note TEXT,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Resolved')),
  resolution_note TEXT,
  resolved_by TEXT,
  resolved_at TEXT,
  document_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX critical_dates_store ON critical_dates(store_id);

-- Rent Schedule tab: one row per rent period.
CREATE TABLE rent_schedule (
  rent_id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  location_name TEXT,
  period_label TEXT,
  period_start TEXT,
  period_end TEXT,
  annual_rent REAL,
  monthly_rent REAL,
  source_document TEXT,
  page TEXT,
  source_note TEXT,
  verified TEXT,
  verified_by TEXT,
  verified_at TEXT,
  document_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX rent_schedule_store ON rent_schedule(store_id);

-- Documents tab: one row per file. Files uploaded to the app live in R2 (r2_key);
-- rows imported from the sheet may only have an external (Drive) link.
CREATE TABLE documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id TEXT NOT NULL,
  category TEXT,
  file_title TEXT NOT NULL,
  link TEXT,
  file_id TEXT,
  type TEXT,
  notes TEXT,
  doc_type TEXT,
  doc_date TEXT,
  execution TEXT,
  is_draft INTEGER NOT NULL DEFAULT 0,
  original_filename TEXT,
  r2_key TEXT,
  size_bytes INTEGER,
  content_type TEXT,
  extraction_status TEXT NOT NULL DEFAULT 'none',
  extraction_json TEXT,
  extraction_error TEXT,
  extraction_model TEXT,
  extracted_at TEXT,
  uploaded_by TEXT,
  uploaded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX documents_store ON documents(store_id);

-- Mason Cleanup tab: one row per issue.
CREATE TABLE cleanup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id TEXT,
  issue_type TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('URGENT', 'High', 'Medium', 'Low')),
  file_title TEXT,
  link TEXT,
  detail TEXT,
  suggested_action TEXT,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In progress', 'Done')),
  document_id INTEGER,
  source TEXT NOT NULL DEFAULT 'user',
  run_id INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);
CREATE INDEX cleanup_store ON cleanup(store_id);

-- One row per AI extraction run for a store.
CREATE TABLE extraction_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'error')),
  step TEXT,
  trigger_document_ids TEXT,
  force_reextract INTEGER NOT NULL DEFAULT 0,
  workflow_id TEXT,
  report_json TEXT,
  error TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX extraction_runs_store ON extraction_runs(store_id);

-- Pipeline, Acquisitions and Sources tabs: kept as free-form tables so whatever columns
-- the sheet has today survive the import unchanged.
CREATE TABLE sheet_tabs (
  tab TEXT PRIMARY KEY,
  columns_json TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE sheet_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab TEXT NOT NULL REFERENCES sheet_tabs(tab) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);
CREATE INDEX sheet_rows_tab ON sheet_rows(tab, position);

-- Scope notes: stores that must never be added to Locations.
CREATE TABLE exclusions (
  store_id TEXT PRIMARY KEY COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('excluded', 'terminated', 'pipeline_only')),
  note TEXT
);

-- Every change to tracker data, by a person, the AI, or an import.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'ai', 'import', 'system')),
  entity TEXT NOT NULL,
  entity_id TEXT,
  store_id TEXT,
  field TEXT,
  old_value TEXT,
  new_value TEXT,
  note TEXT,
  run_id INTEGER
);
CREATE INDEX audit_store ON audit_log(store_id, at);

INSERT INTO exclusions (store_id, kind, note) VALUES
  ('4002A', 'excluded', 'TN — permanently excluded (Chris, 2026-09-20)'),
  ('4020A', 'excluded', 'TN — permanently excluded (Chris, 2026-09-20)'),
  ('4069', 'excluded', 'TN — permanently excluded (Chris, 2026-09-20)'),
  ('4077', 'excluded', 'TN — permanently excluded (Chris, 2026-09-20)'),
  ('4081', 'terminated', 'Terminated and excluded'),
  ('4085', 'terminated', 'Terminated and excluded'),
  ('6125', 'pipeline_only', 'LOI only — Pipeline tab, not Locations');

INSERT INTO sheet_tabs (tab, columns_json, position) VALUES
  ('Pipeline', '["site","store_id","city","state","stage","landlord","loi_date","notes","drive_folder"]', 1),
  ('Acquisitions', '["deal","seller","stores","status","closing_date","notes","drive_folder"]', 2),
  ('Sources', '["source","description","link","notes"]', 3);
