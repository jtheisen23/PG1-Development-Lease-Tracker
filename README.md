# PG1 Development & Lease Tracker

A web app that replaces LeaseCake for PG1's lease abstraction, critical dates and alerts.
Upload a store's lease documents. Claude reads them and fills in the tracker, citing a page for each value. The tracker applies PG1's rules in code, and every AI value stays
"AI-extracted, pending Mason review" until Mason verifies the store.

It runs on Cloudflare: a Worker for the API, D1 for the tracker, R2 for the documents and a Workflow for extraction, with the React app served from the same Worker.

## What's in it

| Page | What it does |
| --- | --- |
| **Alerts** | Live filter of Critical Dates: verified Lease Expiration and Renewal Notice Deadline rows within 180 days (passed ones included), bucketed Passed / Critical (≤60) / Watch (61–180). Also shows Gap stores and URGENT cleanup. LeaseCake-only and unverified rows never appear. |
| **Monthly review** | The monthly briefing (alerts, gaps, cleanup, data checks), with copy and download buttons. |
| **Locations** | Columns A–AF of the sheet. Months remaining, days to notice/expiration and urgency are calculated on read (Eastern time) and can't be typed over. The retired LC columns are hidden by default and read-only. |
| **Store page** | Abstract with sources, documents and upload, extraction runs, Lease Terms, Critical Dates, Rent Schedule, cleanup and history for one store. Has the *Mark Verified* and *Send back for review* buttons. |
| **Lease Terms, Critical Dates, Rent Schedule, Documents, Mason Cleanup** | The matching tracker tabs, editable inline according to your role. |
| **Pipeline / Acquisitions / Sources** | Any other tab from the sheet, kept as a simple editable table. |
| **Import & export** | One-time import from the Google Sheet (.xlsx) and export of the whole tracker back to .xlsx. |
| **Activity log** | Every change: who, what, old → new, and which extraction run. |

### Rules enforced in code (not left to the model)

- A value is written only if it cites a page of one of that store's documents; anything else stays blank and is listed in the run report.
- Existing values are never blanked by a run.
- Commencement must be stated in a document.
- Expiration must be stated, or computed from a stated commencement plus a stated term. Otherwise the expiration basis is `Gap - needs commencement letter` and a *Missing commencement letter* cleanup item is added.
- The notice deadline is recalculated as expiration minus the notice period. If the model's arithmetic differs, the code's result wins.
- Struck-through text and tracked deletions in Word files are marked before Claude sees them, so they are not read as agreed terms.
- Social Security, driver's license and other personal ID numbers are never stored. They are redacted from extraction output and imports, refused when typed in, and the document is flagged on Mason Cleanup. A business EIN is not a personal ID and is kept.
- TN stores 4002A, 4020A, 4069 and 4077 are excluded, 4081 and 4085 are terminated, and 6125 is pipeline-only. None of them can be added to Locations, uploaded to or extracted.
- Uploaded files are named `<store #> - <DocType> - <YYYY-MM-DD>.pdf` when the type and signing date are known.
- Cleanup items for stores whose dates fall within 180 days (or have passed) show as URGENT.
- An edit to a verified store by a non-reviewer sends it back to *Edited, pending Mason review*. Editing the expiration or notice deadline on Locations moves the matching Critical Dates row. If no row exists, an unverified one is added, and it appears on Alerts once a source is recorded.
- LeaseCake and its exports are never used as a source. The LC columns are only filled by the one-time import.

### Roles

| Role | Can |
| --- | --- |
| Viewer | Read everything, export |
| Editor | Plus edit, upload and run extraction |
| Reviewer (Mason) | Plus mark stores and lease terms Verified |
| Admin | Plus users, import, deleting documents and stores, and exclusions |

New users get a temporary password and must choose their own before they can do anything else.

## Run it locally

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

Put `ANTHROPIC_API_KEY=...` in `.dev.vars`. To try the app without a key, set `EXTRACTION_MODE=fixture` instead: extraction then returns canned values that are clearly flagged as fixture data.

```bash
npm run dev
```

Open http://localhost:5173 and create the first admin account. Vite proxies `/api` to the Worker on port 8787, and the Workflow runs locally too.

If you run `npm run build` while the Worker is running, restart `wrangler dev` so it picks up the new assets.

Checks:

```bash
npm test
```

```bash
npm run typecheck
```

The tests run the real migration against SQLite. They cover the extraction rules, the importer, Word parsing, dates and urgency, sensitive-data redaction, and the API's sign-in, role and exclusion guards. One test runs upload → extraction → review end to end.

## Deploy to Cloudflare

1. Create the database and bucket:
   ```bash
   npx wrangler d1 create pg1-lease-tracker
   ```
   Put the printed `database_id` into `wrangler.jsonc`.
   ```bash
   npx wrangler r2 bucket create pg1-lease-tracker-files
   ```
2. Add the secrets:
   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   ```
   Recommended: a setup code, so only someone who has it can claim the first admin account on a fresh deployment.
   ```bash
   npx wrangler secret put SETUP_CODE
   ```
3. Build, migrate and deploy:
   ```bash
   npm run deploy
   ```
4. Open the Worker URL, create the admin account (enter the setup code), then add users under **Users**.

To restrict who can reach the app at all, put it behind Cloudflare Access as well.

The live deployment is behind Cloudflare Access (Zero Trust team `pg1dev`). Anyone with an `@pg1restaurants.com` email gets a one-time code by email, then sees the app's own sign-in. A sign-in lasts 7 days; if it expires while the app is open, the app reloads to sign in again. The Access application "PG1 Lease Tracker" is attached to the Worker itself, so the workers.dev URL, preview URLs and any custom domain added later are all covered. To change who gets in: Zero Trust → Access controls → Applications → PG1 Lease Tracker → Policies.

**Live deployment:** https://pg1-lease-tracker.pg1dev.workers.dev (Cloudflare account "PG1 Development Lease Tracker"; `account_id` and `database_id` are already set in `wrangler.jsonc`).

### Automatic deploys

GitHub Actions (`.github/workflows/deploy.yml`) typechecks and tests every push and pull request. When the repository's default branch changes, it then runs `npm run deploy`: build, apply any new D1 migrations, deploy the Worker. To ship an update, merge it into the default branch. To redeploy without a change, run the workflow by hand: **Actions → Test and deploy → Run workflow**, on the default branch.

It needs one repository secret, `CLOUDFLARE_API_TOKEN`:

1. In Cloudflare: **Manage account → Account API tokens → Create Token**, template **Edit Cloudflare Workers**.
2. Add the permission **Account → D1 → Edit** (for migrations).
3. Under **Account Resources**, choose only "PG1 Development Lease Tracker". Under **Zone Resources**, choose **All zones from an account** with that same account (the Worker has no routes, so this grants nothing today).
4. Create it and copy the token.
5. In GitHub: **Settings → Secrets and variables → Actions → New repository secret**, name `CLOUDFLARE_API_TOKEN`, paste the token.

If a deploy fails with an authorization error, the log names the missing permission: add it to the token in Cloudflare.

Deploying by hand still works: `npm run deploy`.

Deploying from a Claude cloud session: that environment's proxy replaces the `Authorization` header on every request to api.cloudflare.com. The static-asset upload step uses a one-time upload token in that header, so wrangler's asset upload fails with `401 Unauthorized`. The workaround: upload changed files through the Cloudflare connector (upload session, then `workers/assets/upload` with the session token), then run `wrangler deploy`. It reports "No updated asset files to upload" and deploys the Worker. Deploying from your own computer is not affected.

Files too large to pass to the connector inline (the JS bundles) can be staged first, with the owner's OK: put each one in the `pg1-lease-tracker-files` bucket at `_deploy-tmp/<hash>` through the R2 REST API (a plain request from the session, so the proxy's credentials apply), have the connector read them from there for the upload, and delete `_deploy-tmp/` afterwards. Hashes are wrangler's: the first 32 hex characters of BLAKE3 over the file's base64 contents followed by its extension.

## Moving off the Google Sheet

1. In the sheet: **File → Download → Microsoft Excel (.xlsx)**.
2. In the app: **Import & export → choose the file → Preview**. The preview shows the row counts per tab, ignored columns, dates that aren't complete (they are left blank), redactions and skipped excluded stores.
3. Choose **Replace**, which clears the tracker tabs (uploaded documents are kept), or **Merge**, which updates store by store.

The import maps columns by header name. It skips Alerts and the calculated columns because the app rebuilds them, and it keeps Pipeline, Acquisitions and Sources as their own tabs.

## Extraction

Each run has two steps. First, every document is read on its own: PDFs go to Claude as documents, and Word files as text with strikes and deletions marked. Then a reconciliation pass applies document precedence across the store (signed over draft, latest amendment first, commencement letter for dates) and proposes tracker values with citations. The Worker then checks those values against the rules above before writing anything.

Runs execute as a Cloudflare Workflow, so they survive restarts and retry failed documents.

- **Model:** `claude-opus-5-5` (`CLAUDE_MODEL` in `wrangler.jsonc`), with adaptive thinking and structured output.
- **Fallback:** the API's server-side fallback is enabled. If a safety classifier declines a request, the API retries it on its default fallback model instead of failing.
- **Usage:** recorded per run.
