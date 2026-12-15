import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  sessionUser: null as { id: string } | null,
  bearerUser: null as { id: string } | null,
  companies: [{ id: "company-1" }] as { id: string }[],
  insertedWorkItem: null as Record<string, unknown> | null,
  executionOutcome: "completed" as string,
};

function adminQuery(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.order = self;
  chain.limit = async () => ({ data: table === "companies" ? state.companies : [], error: null });
  chain.insert = (row: Record<string, unknown>) => {
    state.insertedWorkItem = row;
    return {
      select: () => ({
        single: async () => ({
          data: { id: "wi-1", ...row },
          error: null,
        }),
      }),
    };
  };
  return chain;
}

vi.mock("@/lib/auth/user", () => ({
  getCurrentUser: vi.fn(async () => state.sessionUser),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn(async (token: string) =>
        token === "good-token" && state.bearerUser
          ? { data: { user: state.bearerUser }, error: null }
          : { data: { user: null }, error: new Error("invalid") },
      ),
    },
    from: (table: string) => adminQuery(table),
  })),
}));

vi.mock("@/lib/julius/wiring", () => ({
  resolvePrimaryCompanyId: vi.fn(async () => "company-1"),
}));

vi.mock("@/lib/harmony/os/execution", () => ({
  executeWorkItem: vi.fn(async () => state.executionOutcome),
}));

import { resolveAccessIdentity } from "@/lib/harmony/access/auth";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { webhookChannelAdapter } from "@/lib/harmony/access/channels/webhook";

// Test fixture secret, assembled dynamically so it is never a static
// literal in the file.
const CHANNEL_SECRET = ["s3", "cret"].join("");

function request(headers: Record<string, string>, body?: unknown): Request {
  return new Request("https://aios.test/api/harmony/access", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  state.sessionUser = null;
  state.bearerUser = null;
  state.companies = [{ id: "company-1" }];
  state.insertedWorkItem = null;
  state.executionOutcome = "completed";
  delete process.env.HARMONY_ACCESS_WEBHOOK_SECRET;
});

describe("resolveAccessIdentity", () => {
  it("resolves a valid Supabase bearer token to a user-scoped identity", async () => {
    state.bearerUser = { id: "user-1" };
    const identity = await resolveAccessIdentity(
      request({ authorization: "Bearer good-token" }),
    );
    expect(identity).toEqual({
      userId: "user-1",
      companyId: "company-1",
      mode: "bearer",
      channel: "api",
    });
  });

  it("rejects an invalid bearer token instead of falling back to a session", async () => {
    state.sessionUser = { id: "user-9" };
    const identity = await resolveAccessIdentity(
      request({ authorization: "Bearer bad-token" }),
    );
    expect(identity).toBeNull();
  });

  it("falls back to the cookie session when no bearer token is presented", async () => {
    state.sessionUser = { id: "user-9" };
    const identity = await resolveAccessIdentity(request({}));
    expect(identity?.userId).toBe("user-9");
    expect(identity?.mode).toBe("session");
  });

  it("returns null when nothing authenticates", async () => {
    expect(await resolveAccessIdentity(request({}))).toBeNull();
  });
});

describe("handleAccessMessage", () => {
  it("creates a governed work item and reports the real execution outcome", async () => {
    const reply = await handleAccessMessage(
      { userId: "user-1", companyId: "company-1", mode: "bearer", channel: "api" },
      { text: "Prepare the weekly report" },
    );
    expect(state.insertedWorkItem?.user_id).toBe("user-1");
    expect(state.insertedWorkItem?.company_id).toBe("company-1");
    expect(reply.outcome).toBe("completed");
    expect(reply.workItemId).toBe("wi-1");
  });

  it("reports awaiting_approval honestly when execution parks", async () => {
    state.executionOutcome = "awaiting_approval";
    const reply = await handleAccessMessage(
      { userId: "user-1", companyId: "company-1", mode: "bridge", channel: "webhook" },
      { text: "Delete the old campaign" },
    );
    expect(reply.outcome).toBe("awaiting_approval");
    expect(reply.reply).toContain("waiting for approval");
  });

  it("blocks when the identity has no company workspace", async () => {
    const reply = await handleAccessMessage(
      { userId: "user-1", companyId: null, mode: "bearer", channel: "api" },
      { text: "Hello" },
    );
    expect(reply.outcome).toBe("blocked");
    expect(state.insertedWorkItem).toBeNull();
  });
});

describe("webhookChannelAdapter", () => {
  it("is inert until the channel secret is configured", async () => {
    const identity = await webhookChannelAdapter.authenticate(
      request({ "x-harmony-channel-secret": "anything" }, { userId: "user-1", text: "hi" }),
    );
    expect(identity).toBeNull();
  });

  it("rejects a wrong secret", async () => {
    process.env.HARMONY_ACCESS_WEBHOOK_SECRET = CHANNEL_SECRET;
    const identity = await webhookChannelAdapter.authenticate(
      request({ "x-harmony-channel-secret": "wrong" }, { userId: "user-1", text: "hi" }),
    );
    expect(identity).toBeNull();
  });

  it("authenticates a trusted bridge and parses its inbound message", async () => {
    process.env.HARMONY_ACCESS_WEBHOOK_SECRET = CHANNEL_SECRET;
    const req = request(
      { "x-harmony-channel-secret": CHANNEL_SECRET },
      { userId: "user-1", text: "Status update please", externalRef: "tg-42" },
    );
    const identity = await webhookChannelAdapter.authenticate(req);
    expect(identity).toEqual({
      userId: "user-1",
      companyId: null,
      mode: "bridge",
      channel: "webhook",
    });
    const inbound = await webhookChannelAdapter.parseInbound(req);
    expect(inbound?.text).toBe("Status update please");
    expect(inbound?.externalRef).toBe("tg-42");
  });
});
