import type { SessionUser } from "../shared/types";

export interface ExtractionParams {
  runId: number;
}

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  EXTRACTION: Workflow<ExtractionParams>;
  TRACKER_TIMEZONE?: string;
  CLAUDE_MODEL?: string;
  /** "claude" (default) or "fixture" (canned results for local demos and tests; never in production). */
  EXTRACTION_MODE?: string;
  ANTHROPIC_API_KEY?: string;
  /** Optional: required to create the first admin account. */
  SETUP_CODE?: string;
}

export type AppBindings = { Bindings: Env; Variables: { user: SessionUser } };
