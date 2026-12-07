// React calls whatever an effect returns as its cleanup. An effect written as `() => someCall()` returns
// that call's result: window.scrollTo returns a Promise in current Chrome, which crashed the app on every
// page change. Effects must use a braced body (and return only a cleanup function), and never be async.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

describe("React effects in the web app", () => {
  it("never return a value from a concise arrow body, and are never async", () => {
    const bad: string[] = [];
    for (const file of sourceFiles(join(__dirname, "..", "src", "web"))) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/use(Layout|Insertion)?Effect\(\s*(async\b|\(\)\s*=>(?!\s*\{))/.test(line)) bad.push(`${file.split("src/web/")[1]}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
