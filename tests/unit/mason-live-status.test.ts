import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isRetiredRuntimeStatusMessage } from "@/lib/workforce/chat";

/**
 * Audit remediation item 4 (2027-01-01): Mason's agent page showed the
 * live certification card ("Ready") beside frozen July-era chat rows
 * ("Mason runtime: blocked. GitHub=false … Supabase=false,
 * HyperAgent=false. GitHub integration disconnected."). The retired
 * probe that wrote those rows no longer exists — its format carries
 * Supabase=/HyperAgent= fields the current probe
 * (masonRuntimeHealth) has never had. These tests pin the predicate
 * that hides/purges exactly those rows and the page's live status
 * block, which reads the same live sources as the card.
 */
describe("isRetiredRuntimeStatusMessage", () => {
  it("matches the frozen July-era verdict quoted in the audit", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason runtime: blocked. GitHub=false, Vercel=true, Supabase=false, HyperAgent=false. GitHub integration disconnected.",
      ),
    ).toBe(true);
  });

  it("does not match the current runtime format", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason runtime blocked. GitHub=true, Vercel=healthy (canonical_deployment), Harmony=true.",
      ),
    ).toBe(false);
  });

  it("does not match ordinary conversation", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason, please open a PR for the Supabase migration and check the HyperAgent notes.",
      ),
    ).toBe(false);
  });

  it("requires both retired markers", () => {
    expect(isRetiredRuntimeStatusMessage("Status: Supabase=false today.")).toBe(false);
    expect(isRetiredRuntimeStatusMessage("Status: HyperAgent=false today.")).toBe(false);
  });

  it("matches variant 2 exactly as observed live after the first purge", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason runtime: blocked. Mason runtime blocked. GitHub=false, Vercel=true, Harmony=true.",
      ),
    ).toBe(true);
  });

  it("matches variant 2 as the bare probe summary (git-history template)", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason runtime blocked. GitHub=true, Vercel=false, Harmony=false.",
      ),
    ).toBe(true);
  });

  it("matches variant 2 framed by the chat layer with a newline", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason runtime: blocked.\nMason runtime blocked. GitHub=false, Vercel=true, Harmony=true.",
      ),
    ).toBe(true);
  });

  it("does not match the current format framed by the chat layer", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason runtime: blocked.\nMason runtime blocked. GitHub=false, Vercel=unavailable (unavailable), Harmony=false.",
      ),
    ).toBe(false);
  });

  it("does not match genuine prose mentioning GitHub and Harmony", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Mason, GitHub is where the Harmony work lands — please review the runtime notes and open the PR.",
      ),
    ).toBe(false);
  });

  it("does not match a field run quoted mid-message without the status framing", () => {
    expect(
      isRetiredRuntimeStatusMessage(
        "Look at this old log line I found: GitHub=false, Vercel=true, Harmony=true — can we delete rows like it?",
      ),
    ).toBe(false);
  });

  it("does not match a status opening with fewer than three boolean fields", () => {
    expect(
      isRetiredRuntimeStatusMessage("Mason runtime note: GitHub=true, Harmony=true."),
    ).toBe(false);
  });
});

describe("agent page live status wiring", () => {
  const page = readFileSync(
    resolve(process.cwd(), "src/app/(app)/harmony/workforce/[agent]/page.tsx"),
    "utf8",
  );

  it("fetches masonRuntimeHealth for Mason only", () => {
    expect(page).toContain("masonRuntimeHealth(user.id)");
    expect(page).toContain('agent === "mason"');
  });

  it("renders the chat from the filtered list, not the raw rows", () => {
    expect(page).toContain("visibleChat.map(");
    expect(page).toContain("isRetiredRuntimeStatusMessage");
  });
});

describe("purge migration", () => {
  const sql = readFileSync(
    resolve(
      process.cwd(),
      "supabase/migrations/20270101000000_purge_stale_mason_chat_status.sql",
    ),
    "utf8",
  );

  it("deletes only mason assistant rows carrying both retired markers", () => {
    expect(sql).toContain("delete from public.agent_chat_messages");
    expect(sql).toContain("agent = 'mason'");
    expect(sql).toContain("role = 'assistant'");
    expect(sql).toContain("content like '%Supabase=%'");
    expect(sql).toContain("content like '%HyperAgent=%'");
  });

  it("enumerates the count before deleting", () => {
    const countAt = sql.indexOf("select count(*)");
    const deleteAt = sql.indexOf("delete from public.agent_chat_messages");
    expect(countAt).toBeGreaterThan(-1);
    expect(deleteAt).toBeGreaterThan(countAt);
  });
});

describe("purge migration v2 (boolean-field variant)", () => {
  const sql = readFileSync(
    resolve(
      process.cwd(),
      "supabase/migrations/20270101010000_purge_stale_mason_chat_status_v2.sql",
    ),
    "utf8",
  );

  it("deletes only mason assistant rows", () => {
    expect(sql).toContain("delete from public.agent_chat_messages");
    expect(sql).toContain("agent = 'mason'");
    expect(sql).toContain("role = 'assistant'");
  });

  it("requires the status framing and a run of at least three boolean fields", () => {
    expect(sql).toContain("'^\\s*Mason runtime'");
    expect(sql).toContain("regexp_matches");
    expect(sql).toContain("(GitHub|Vercel|Supabase|HyperAgent|Harmony)=(true|false)");
    expect(sql).toContain(">= 3");
  });

  it("excludes the current format's evidence-tier marker", () => {
    expect(sql).toContain("Vercel=[A-Za-z_]+ \\(");
  });

  it("stays disjoint from the variant-1 purge", () => {
    expect(sql).toContain("not (content like '%Supabase=%' and content like '%HyperAgent=%')");
  });

  it("enumerates the count before deleting", () => {
    const countAt = sql.indexOf("select count(*)");
    const deleteAt = sql.indexOf("delete from public.agent_chat_messages");
    expect(countAt).toBeGreaterThan(-1);
    expect(deleteAt).toBeGreaterThan(countAt);
  });
});
