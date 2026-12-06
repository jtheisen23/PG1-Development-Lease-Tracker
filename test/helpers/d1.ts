// A small D1 stand-in over better-sqlite3, covering what the app uses:
// prepare / bind / all / first / run / batch. Runs the real migration files.

import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Param = string | number | null | boolean | undefined;

function norm(p: Param): string | number | null {
  if (p === undefined) return null;
  if (typeof p === "boolean") return p ? 1 : 0;
  return p;
}

class Stmt {
  constructor(
    private db: Database.Database,
    private sql: string,
    private params: Param[] = [],
  ) {}
  bind(...params: Param[]) {
    return new Stmt(this.db, this.sql, params);
  }
  private st() {
    return this.db.prepare(this.sql);
  }
  async all<T>() {
    const st = this.st();
    if (st.reader) return { results: st.all(...this.params.map(norm)) as T[], success: true, meta: {} };
    st.run(...this.params.map(norm));
    return { results: [] as T[], success: true, meta: {} };
  }
  async first<T>(col?: string) {
    const st = this.st();
    const row = (st.reader ? st.get(...this.params.map(norm)) : undefined) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (col ? row[col] : row) as T;
  }
  async run() {
    return this.runSync();
  }
  runSync() {
    const st = this.st();
    if (st.reader) {
      st.all(...this.params.map(norm));
      return { success: true, results: [], meta: { changes: 0, last_row_id: 0 } };
    }
    const info = st.run(...this.params.map(norm));
    return { success: true, results: [], meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
  }
}

export function makeD1() {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const dir = join(__dirname, "..", "..", "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(dir, f), "utf8"));
  const d1 = {
    prepare: (sql: string) => new Stmt(sqlite, sql),
    batch: async (stmts: Stmt[]) => sqlite.transaction(() => stmts.map((s) => s.runSync()))(),
    exec: async (sql: string) => sqlite.exec(sql),
  };
  return { d1: d1 as unknown as D1Database, sqlite };
}

/** In-memory R2 stand-in: put / get / delete. */
export function makeR2() {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const r2 = {
    async put(key: string, value: ReadableStream | ArrayBuffer | Uint8Array | string, opts?: { httpMetadata?: { contentType?: string } }) {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : new Uint8Array(await new Response(value).arrayBuffer());
      store.set(key, { bytes, contentType: opts?.httpMetadata?.contentType });
      return {};
    },
    async get(key: string) {
      const o = store.get(key);
      if (!o) return null;
      return {
        body: new Response(o.bytes as Uint8Array<ArrayBuffer>).body,
        arrayBuffer: async () => o.bytes.buffer.slice(o.bytes.byteOffset, o.bytes.byteOffset + o.bytes.byteLength),
        httpMetadata: { contentType: o.contentType },
        writeHttpMetadata: (h: Headers) => o.contentType && h.set("content-type", o.contentType),
        size: o.bytes.byteLength,
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
  return { r2: r2 as unknown as R2Bucket, store };
}
