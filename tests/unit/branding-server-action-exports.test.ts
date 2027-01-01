import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guard for the 2027-01-01 branding-upload outage.
 *
 * upload-action.ts is a "use server" file. Next.js forbids value exports
 * from such files: exporting the BRANDING_PATH_COLUMNS constant object made
 * the module throw at evaluation in production —
 *   Error: A "use server" file can only export async functions, found object.
 * — so requestUploadTicket / completeUpload never ran and every branding
 * upload failed with a 500. Vitest cannot catch this class of failure (the
 * module imports fine under test), so this test reads the source from disk
 * and asserts the invariant directly: the only value exports allowed are
 * `export async function`. Type-only exports (interface / type) are legal
 * in "use server" files and are permitted.
 */
describe("branding upload-action server-action exports", () => {
  const source = readFileSync(
    resolve(
      process.cwd(),
      "src/app/(app)/settings/branding/upload-action.ts",
    ),
    "utf8",
  );

  it('is a "use server" file (the invariant applies)', () => {
    expect(source.startsWith('"use server";')).toBe(true);
  });

  it("exports no values other than async functions", () => {
    const valueExports = source
      .split("\n")
      .filter((line) =>
        /^export\s+(const|let|var|function|class)\s/.test(line),
      );
    expect(valueExports).toEqual([]);
  });

  it("still exports the async server actions", () => {
    expect(source).toMatch(/^export async function requestUploadTicket\(/m);
    expect(source).toMatch(/^export async function completeUpload\(/m);
    expect(source).toMatch(/^export async function resolveUploadUrl\(/m);
  });
});
