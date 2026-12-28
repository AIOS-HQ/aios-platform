import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression contract for the round-2 install failure.
 *
 * Root cause: the atomic apply RPCs for install/update inserted their success
 * evidence into public.agent_autonomy_audit WITHOUT the table's legacy
 * NOT NULL columns `agent` and `decision` (no defaults). Postgres raised a
 * not-null violation inside the RPC, the whole transaction rolled back (no
 * company_installations row), and the UI showed only the generic
 * "Something went wrong. Try again." — while the mocked RPC in the runtime
 * tests happily returned success, so nothing caught it.
 *
 * This test replays the migration chain statically: it derives the audit
 * table's required (NOT NULL, no-default) columns from the CREATE TABLE +
 * ADD COLUMN statements, then checks that the LATEST definition of every
 * marketplace apply RPC writes all of them in its audit insert.
 */

const MIGRATIONS_DIR = path.join(process.cwd(), "supabase/migrations");

function migrationFiles(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

function readMigration(file: string): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
}

/** Columns of agent_autonomy_audit that are NOT NULL and carry no default. */
function requiredAuditColumns(): Set<string> {
  const required = new Set<string>();
  for (const file of migrationFiles()) {
    const sql = readMigration(file);
    // Base CREATE TABLE block for the audit table.
    const create = sql.match(
      /create table if not exists public\.agent_autonomy_audit \(([\s\S]*?)\n\);/,
    );
    if (create) {
      for (const line of create[1].split("\n")) {
        const m = line.match(/^\s{2}([a-z_][a-z0-9_]*)\s+(.+?),?\s*$/);
        if (!m) continue;
        const [, column, rest] = m;
        if (/\bnot null\b/i.test(rest) && !/\bdefault\b/i.test(rest)) {
          required.add(column);
        }
      }
    }
    // Later ADD COLUMN statements against the audit table.
    for (const m of sql.matchAll(
      /alter table if exists public\.agent_autonomy_audit\s+add column if not exists\s+([a-z_][a-z0-9_]*)\s+([^,;]+)/gi,
    )) {
      const [, column, rest] = m;
      if (/\bnot null\b/i.test(rest) && !/\bdefault\b/i.test(rest)) {
        required.add(column);
      }
    }
  }
  return required;
}

/** The audit-insert column list of the latest definition of an apply RPC. */
function latestRpcAuditColumns(fnName: string): string[] | null {
  let columns: string[] | null = null;
  for (const file of migrationFiles()) {
    const sql = readMigration(file);
    if (!sql.includes(`create or replace function public.${fnName}`)) continue;
    const insert = sql.match(
      /insert into public\.agent_autonomy_audit \(([\s\S]*?)\) values/,
    );
    if (insert) {
      columns = insert[1]
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
    }
  }
  return columns;
}

describe("agent_autonomy_audit schema contract (defect #1)", () => {
  it("derives the legacy NOT NULL columns from the base table", () => {
    const required = requiredAuditColumns();
    // The two columns whose omission broke every governed install/update.
    expect(required.has("agent")).toBe(true);
    expect(required.has("decision")).toBe(true);
    expect(required.has("user_id")).toBe(true);
    expect(required.has("action")).toBe(true);
    // Sanity: defaulted / nullable columns are not required.
    expect(required.has("id")).toBe(false);
    expect(required.has("created_at")).toBe(false);
    expect(required.has("payload")).toBe(false);
  });

  it.each([
    "marketplace_apply_install_with_evidence",
    "marketplace_apply_update_with_evidence",
    "marketplace_apply_rollback_with_evidence",
    "marketplace_apply_uninstall_with_evidence",
  ])("the latest %s writes every required audit column", (fnName) => {
    const required = requiredAuditColumns();
    const columns = latestRpcAuditColumns(fnName);
    expect(columns, `${fnName} must insert into agent_autonomy_audit`).not.toBeNull();
    for (const col of required) {
      expect(columns, `${fnName} omits NOT NULL column "${col}"`).toContain(col);
    }
  });

  it("the TS evidence writers include the required columns too", () => {
    const actions = fs.readFileSync(
      path.join(process.cwd(), "src/lib/marketplace/actions.ts"),
      "utf8",
    );
    const installPersist = actions.slice(
      actions.indexOf("async function persistInstallDecisionEvidence"),
      actions.indexOf("async function persistUpdateDecisionEvidence"),
    );
    expect(installPersist).toContain('agent: "harmony"');
    expect(installPersist).toContain("decision: input.decision");

    const updatePersist = actions.slice(
      actions.indexOf("async function persistUpdateDecisionEvidence"),
      actions.indexOf("async function persistRollbackDecisionEvidence"),
    );
    expect(updatePersist).toContain('agent: "harmony"');
    expect(updatePersist).toContain("user_id: input.userId");
    expect(updatePersist).toContain('action: "marketplace_update"');
  });
});
