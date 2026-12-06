// Drives the real Worker app (Hono) with in-memory D1/R2 and an inline Workflow:
// sign-in, role guards, upload → extraction → tracker, and verification.

import { beforeAll, describe, expect, it } from "vitest";
import app, { ExtractionWorkflow } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { REVIEW_PENDING, REVIEW_VERIFIED } from "../src/shared/constants";
import { makeD1, makeR2 } from "./helpers/d1";

const queued: number[] = [];
const env = {
  DB: makeD1().d1,
  FILES: makeR2().r2,
  ASSETS: { fetch: async () => new Response("<!doctype html><title>app</title>", { headers: { "content-type": "text/html" } }) },
  EXTRACTION: {
    create: async ({ id, params }: { id: string; params: { runId: number } }) => {
      queued.push(params.runId);
      return { id };
    },
    get: async (id: string) => ({ id, status: async () => ({ status: "complete" }) }),
  },
  EXTRACTION_MODE: "fixture",
  SETUP_CODE: "open-sesame",
} as unknown as Env;

/** Runs queued extraction runs through the real Workflow class with an inline step runner. */
async function drainWorkflows() {
  const step = { do: async (_name: string, a: unknown, b?: unknown) => ((b ?? a) as () => Promise<unknown>)() };
  while (queued.length) {
    const runId = queued.shift()!;
    const wf = new ExtractionWorkflow({} as never, env);
    await wf.run({ payload: { runId }, timestamp: new Date(), instanceId: `t-${runId}` } as never, step as never);
  }
}

type Opts = { cookie?: string; body?: unknown; form?: FormData; csrf?: boolean };
async function call(method: string, path: string, o: Opts = {}) {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf !== false) headers["X-Requested-With"] = "fetch";
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(o.body);
  }
  const res = await app.request(`http://localhost${path}`, { method, headers, body }, env);
  const setCookie = res.headers.get("set-cookie");
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, json: json as Record<string, any>, cookie: setCookie ? setCookie.split(";")[0] : undefined };
}

async function login(email: string, password: string) {
  const r = await call("POST", "/api/auth/login", { body: { email, password } });
  expect(r.status).toBe(200);
  return r.cookie!;
}

let admin = "";
let editor = "";
let viewer = "";

beforeAll(async () => {
  const noCode = await call("POST", "/api/auth/setup", { body: { email: "admin@example.com", password: "correct-horse-battery" } });
  expect(noCode.status).toBe(403);
  const setup = await call("POST", "/api/auth/setup", { body: { email: "admin@example.com", password: "correct-horse-battery", setup_code: "open-sesame" } });
  expect(setup.status).toBe(200);
  admin = setup.cookie!;
  for (const [email, role] of [["editor@example.com", "editor"], ["viewer@example.com", "viewer"]]) {
    const r = await call("POST", "/api/users", { cookie: admin, body: { email, role, password: "temporary-pass-1" } });
    expect(r.status).toBe(200);
  }
  editor = await login("editor@example.com", "temporary-pass-1");
  viewer = await login("viewer@example.com", "temporary-pass-1");
});

describe("auth", () => {
  it("rejects signed-out requests and a second setup", async () => {
    expect((await call("GET", "/api/locations")).status).toBe(401);
    expect((await call("POST", "/api/auth/setup", { body: { email: "x@example.com", password: "another-long-pass", setup_code: "open-sesame" } })).status).toBe(409);
    expect((await call("POST", "/api/auth/login", { body: { email: "admin@example.com", password: "wrong-password" } })).status).toBe(401);
  });

  it("requires the CSRF header on writes", async () => {
    expect((await call("POST", "/api/locations", { cookie: admin, csrf: false, body: { store_id: "T9" } })).status).toBe(403);
  });

  it("makes new users choose their own password before using the API", async () => {
    expect((await call("GET", "/api/locations", { cookie: editor })).status).toBe(403);
    for (const cookie of [editor, viewer]) {
      const r = await call("POST", "/api/auth/change-password", { cookie, body: { current: "temporary-pass-1", next: "my-own-password-1" } });
      expect(r.status).toBe(200);
    }
    expect((await call("GET", "/api/locations", { cookie: editor })).status).toBe(200);
  });

  it("serves the web app for non-API paths and 404s unknown API paths", async () => {
    const page = await app.request("http://localhost/locations", {}, env);
    expect(await page.text()).toContain("<title>app</title>");
    expect((await call("GET", "/api/nope", { cookie: admin })).status).toBe(404);
  });
});

describe("roles and exclusions", () => {
  it("lets viewers read but not write", async () => {
    expect((await call("GET", "/api/reports/alerts", { cookie: viewer })).status).toBe(200);
    expect((await call("POST", "/api/locations", { cookie: viewer, body: { store_id: "T1" } })).status).toBe(403);
    const form = new FormData();
    form.set("store_id", "T1");
    form.append("files", new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" }));
    expect((await call("POST", "/api/documents", { cookie: viewer, form })).status).toBe(403);
  });

  it("keeps editors out of user admin, import and verification", async () => {
    expect((await call("GET", "/api/users", { cookie: editor })).status).toBe(403);
    expect((await call("POST", "/api/import/preview", { cookie: editor, body: { sheets: {} } })).status).toBe(403);
  });

  it("refuses excluded, terminated and pipeline-only stores on Locations", async () => {
    for (const id of ["4002A", "4069", "4081", "6125"]) {
      expect((await call("POST", "/api/locations", { cookie: admin, body: { store_id: id } })).status).toBe(409);
    }
    const form = new FormData();
    form.set("store_id", "4077");
    form.append("files", new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" }));
    expect((await call("POST", "/api/documents", { cookie: admin, form })).status).toBe(409);
  });

  it("refuses personal ID numbers typed into the tracker", async () => {
    const r = await call("POST", "/api/locations", { cookie: editor, body: { store_id: "T2", rent_note: "Guarantor SSN 123-45-6789" } });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.json)).not.toContain("6789");
  });
});

describe("upload → extraction → review", () => {
  it("names the file, extracts it, writes flagged values and waits for Mason", async () => {
    expect((await call("POST", "/api/locations", { cookie: editor, body: { store_id: "T1", location_name: "Test Store" } })).status).toBe(200);
    const form = new FormData();
    form.set("store_id", "T1");
    form.set("doc_type", "Lease");
    form.set("doc_date", "2016-11-15");
    form.set("extract", "1");
    form.append("files", new File(["%PDF-1.4 fake lease"], "scan001.pdf", { type: "application/pdf" }));
    const up = await call("POST", "/api/documents", { cookie: editor, form });
    expect(up.status).toBe(200);
    expect(up.json.run?.status).toBe("queued");

    const docs = await call("GET", "/api/documents?store_id=T1", { cookie: editor });
    expect(docs.json.documents[0].file_title).toBe("T1 - Lease - 2016-11-15.pdf");

    await drainWorkflows();
    const runR = await call("GET", `/api/extraction/runs/${up.json.run.id}`, { cookie: editor });
    expect(runR.json.run.status).toBe("done");

    const store = await call("GET", "/api/locations/T1", { cookie: editor });
    const loc = store.json.location;
    expect(loc.review_status).toBe(REVIEW_PENDING);
    expect(loc.data_flags ?? "").toContain("FIXTURE");
    expect(loc.lc_expiration ?? null).toBeNull();

    // A duplicate upload is accepted but called out.
    const again = new FormData();
    again.set("store_id", "T1");
    again.append("files", new File(["%PDF-1.4 fake lease"], "scan001.pdf", { type: "application/pdf" }));
    expect((await call("POST", "/api/documents", { cookie: editor, form: again })).json.duplicates).toHaveLength(1);
  });

  it("only reviewers and admins can mark a store verified; an edit sends it back for review", async () => {
    expect((await call("POST", "/api/locations/T1/verify", { cookie: editor, body: {} })).status).toBe(403);
    expect((await call("POST", "/api/locations/T1/verify", { cookie: admin, body: {} })).status).toBe(200);
    expect((await call("GET", "/api/locations/T1", { cookie: editor })).json.location.review_status).toBe(REVIEW_VERIFIED);

    const patch = await call("PATCH", "/api/locations/T1", { cookie: editor, body: { landlord: "Corrected Landlord LLC" } });
    expect(patch.status).toBe(200);
    expect((await call("GET", "/api/locations/T1", { cookie: editor })).json.location.review_status).toBe("Edited, pending Mason review");
  });

  it("refuses edits to the retired LeaseCake columns and to computed columns", async () => {
    const r = await call("PATCH", "/api/locations/T1", { cookie: admin, body: { lc_expiration: "2030-01-01", urgency: "Longer" } });
    expect(r.status).toBe(400);
    expect((await call("GET", "/api/locations/T1", { cookie: admin })).json.location.lc_expiration ?? null).toBeNull();
  });

  it("records every change in the activity log", async () => {
    const log = await call("GET", "/api/reports/audit?store_id=T1", { cookie: viewer });
    const notes = JSON.stringify(log.json);
    expect(notes).toContain("Uploaded");
    expect(notes).toContain("Corrected Landlord LLC");
  });
});
