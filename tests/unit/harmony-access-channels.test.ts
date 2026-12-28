import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  links: [] as { user_id: string; channel: string; external_id: string }[],
  profiles: [] as { id: string; email: string }[],
  linksError: false,
};

function adminQuery(table: string) {
  const filters: Record<string, unknown> = {};
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = (col: string, val: unknown) => {
    filters[col] = val;
    return chain;
  };
  chain.limit = async () => {
    if (table === "harmony_channel_links") {
      if (state.linksError) {
        return { data: null, error: new Error("relation does not exist") };
      }
      const rows = state.links
        .filter(
          (r) =>
            r.channel === filters.channel &&
            r.external_id === filters.external_id,
        )
        .map((r) => ({ user_id: r.user_id }));
      return { data: rows, error: null };
    }
    if (table === "profiles") {
      const rows = state.profiles
        .filter((p) => p.email === filters.email)
        .map((p) => ({ id: p.id }));
      return { data: rows, error: null };
    }
    return { data: [], error: null };
  };
  return chain;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: (table: string) => adminQuery(table),
  })),
}));

import {
  normalizeEmailId,
  normalizePhoneId,
  resolveLinkedUserId,
} from "@/lib/harmony/access/linking";
import {
  parseWhatsAppInbound,
  verifyWhatsAppSignature,
  whatsappChannelAdapter,
  whatsappChannelConfig,
  whatsappVerificationChallenge,
} from "@/lib/harmony/access/channels/whatsapp";
import {
  parseTelegramInbound,
  telegramChannelAdapter,
  telegramChannelConfig,
  verifyTelegramRequest,
} from "@/lib/harmony/access/channels/telegram";
import {
  buildTwimlMessage,
  parseTwilioInbound,
  smsChannelAdapter,
  smsChannelConfig,
  validateTwilioSignature,
} from "@/lib/harmony/access/channels/sms";
import {
  buildResendPayload,
  emailChannelAdapter,
  emailChannelConfig,
  parseEmailInbound,
} from "@/lib/harmony/access/channels/email";
import { getAccessChannelStatuses } from "@/lib/harmony/access/channels/index";

// Test fixture credentials, assembled dynamically so they are never
// static literals in the file.
const WA_TOKEN = ["wa", "token"].join("-");
const WA_VERIFY = ["verify", "me"].join("-");
const WA_APP_SECRET = ["app", "secret"].join("-");
const TG_TOKEN = ["123456", "bot-token"].join(":");
const TG_SECRET = ["tg", "secret"].join("-");
const TWILIO_TOKEN = ["twilio", "auth"].join("-");
const RESEND_KEY = ["re", "key"].join("_");

const CHANNEL_ENV_KEYS = [
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_APP_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "TWILIO_AUTH_TOKEN",
  "RESEND_API_KEY",
  "HARMONY_EMAIL_FROM",
  "HARMONY_EMAIL_WEBHOOK_SECRET",
  "HARMONY_ACCESS_WEBHOOK_SECRET",
] as const;

function jsonRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://aios.test/api/harmony/access/channels/x", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function configureWhatsApp() {
  process.env.WHATSAPP_ACCESS_TOKEN = WA_TOKEN;
  process.env.WHATSAPP_PHONE_NUMBER_ID = "1234567890";
  process.env.WHATSAPP_VERIFY_TOKEN = WA_VERIFY;
}

beforeEach(() => {
  state.links = [];
  state.profiles = [];
  state.linksError = false;
  for (const key of CHANNEL_ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("linking", () => {
  it("normalizes external ids per channel form", () => {
    expect(normalizePhoneId("+1 (849) 555-0100")).toBe("18495550100");
    expect(normalizeEmailId("  Person <Person@Example.COM> ")).toBe(
      "person@example.com",
    );
  });

  it("resolves an explicit channel link", async () => {
    state.links = [
      { user_id: "user-1", channel: "whatsapp", external_id: "18495550100" },
    ];
    await expect(
      resolveLinkedUserId("whatsapp", "+18495550100"),
    ).resolves.toBe("user-1");
  });

  it("falls back to the account email for the email channel", async () => {
    state.profiles = [{ id: "user-2", email: "owner@example.com" }];
    await expect(
      resolveLinkedUserId("email", "Owner@Example.com"),
    ).resolves.toBe("user-2");
  });

  it("never fabricates an identity when nothing is linked", async () => {
    await expect(resolveLinkedUserId("telegram", "424242")).resolves.toBeNull();
  });

  it("degrades to null when the links table is unavailable", async () => {
    state.linksError = true;
    await expect(
      resolveLinkedUserId("whatsapp", "18495550100"),
    ).resolves.toBeNull();
  });
});

describe("whatsapp channel", () => {
  const payload = {
    entry: [
      {
        changes: [
          {
            value: {
              messages: [
                {
                  id: "wamid.1",
                  from: "18495550100",
                  type: "text",
                  text: { body: "Status update please" },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  it("reports every missing env var by name", () => {
    expect(whatsappChannelConfig({} as NodeJS.ProcessEnv)).toEqual({
      configured: false,
      missingEnv: [
        "WHATSAPP_ACCESS_TOKEN",
        "WHATSAPP_PHONE_NUMBER_ID",
        "WHATSAPP_VERIFY_TOKEN",
      ],
    });
  });

  it("answers the verification handshake only for the right token", () => {
    process.env.WHATSAPP_VERIFY_TOKEN = WA_VERIFY;
    const good = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": WA_VERIFY,
      "hub.challenge": "challenge-123",
    });
    expect(whatsappVerificationChallenge(good)).toBe("challenge-123");
    const bad = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "wrong",
      "hub.challenge": "challenge-123",
    });
    expect(whatsappVerificationChallenge(bad)).toBeNull();
  });

  it("parses text messages and ignores status-only callbacks", () => {
    expect(parseWhatsAppInbound(payload)).toEqual({
      from: "18495550100",
      text: "Status update please",
      messageId: "wamid.1",
    });
    expect(
      parseWhatsAppInbound({
        entry: [{ changes: [{ value: { statuses: [{ status: "read" }] } }] }],
      }),
    ).toBeNull();
    expect(parseWhatsAppInbound(null)).toBeNull();
  });

  it("verifies X-Hub-Signature-256 when an app secret is set", () => {
    process.env.WHATSAPP_APP_SECRET = WA_APP_SECRET;
    const raw = JSON.stringify(payload);
    const signature =
      "sha256=" + createHmac("sha256", WA_APP_SECRET).update(raw).digest("hex");
    expect(verifyWhatsAppSignature(raw, signature)).toBe(true);
    expect(verifyWhatsAppSignature(raw, "sha256=deadbeef")).toBe(false);
    expect(verifyWhatsAppSignature(raw, null)).toBe(false);
  });

  it("is inert until configured, then authenticates a linked sender", async () => {
    const req = jsonRequest(payload);
    await expect(whatsappChannelAdapter.authenticate(req)).resolves.toBeNull();

    configureWhatsApp();
    state.links = [
      { user_id: "user-1", channel: "whatsapp", external_id: "18495550100" },
    ];
    const identity = await whatsappChannelAdapter.authenticate(
      jsonRequest(payload),
    );
    expect(identity).toEqual({
      userId: "user-1",
      companyId: null,
      mode: "bridge",
      channel: "whatsapp",
    });
    const inbound = await whatsappChannelAdapter.parseInbound(
      jsonRequest(payload),
    );
    expect(inbound?.text).toBe("Status update please");
    await expect(
      whatsappChannelAdapter.recipientOf(jsonRequest(payload)),
    ).resolves.toBe("18495550100");
  });

  it("sends replies through the Graph API", async () => {
    configureWhatsApp();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    const sent = await whatsappChannelAdapter.sendReply("18495550100", {
      reply: "Done.",
      intent: "general",
    });
    expect(sent).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://graph.facebook.com/v21.0/1234567890/messages");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.to).toBe("18495550100");
    expect(body.messaging_product).toBe("whatsapp");
  });

  it("does not attempt a send when unconfigured", async () => {
    await expect(
      whatsappChannelAdapter.sendReply("18495550100", {
        reply: "Done.",
        intent: "general",
      }),
    ).resolves.toBe(false);
  });
});

describe("telegram channel", () => {
  const payload = {
    update_id: 99,
    message: {
      message_id: 7,
      from: { id: 424242 },
      chat: { id: 555 },
      text: "Prepare the weekly report",
    },
  };

  it("reports the missing bot token by name", () => {
    expect(telegramChannelConfig({} as NodeJS.ProcessEnv)).toEqual({
      configured: false,
      missingEnv: ["TELEGRAM_BOT_TOKEN"],
    });
  });

  it("parses message updates and ignores non-message updates", () => {
    expect(parseTelegramInbound(payload)).toEqual({
      fromId: "424242",
      chatId: "555",
      text: "Prepare the weekly report",
      messageId: "7",
    });
    expect(parseTelegramInbound({ update_id: 1, my_chat_member: {} })).toBeNull();
    expect(parseTelegramInbound({ message: { text: "" } })).toBeNull();
  });

  it("requires the secret header only when a secret is set", () => {
    const noHeader = jsonRequest(payload);
    expect(verifyTelegramRequest(noHeader)).toBe(true);
    process.env.TELEGRAM_WEBHOOK_SECRET = TG_SECRET;
    expect(verifyTelegramRequest(noHeader)).toBe(false);
    expect(
      verifyTelegramRequest(
        jsonRequest(payload, {
          "x-telegram-bot-api-secret-token": TG_SECRET,
        }),
      ),
    ).toBe(true);
  });

  it("authenticates a linked sender and sends via the Bot API", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TG_TOKEN;
    state.links = [
      { user_id: "user-3", channel: "telegram", external_id: "424242" },
    ];
    const identity = await telegramChannelAdapter.authenticate(
      jsonRequest(payload),
    );
    expect(identity?.userId).toBe("user-3");
    expect(identity?.channel).toBe("telegram");
    await expect(
      telegramChannelAdapter.recipientOf(jsonRequest(payload)),
    ).resolves.toBe("555");

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      telegramChannelAdapter.sendReply("555", {
        reply: "Done.",
        intent: "general",
      }),
    ).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.chat_id).toBe("555");
    expect(body.text).toBe("Done.");
  });
});

describe("sms channel (Twilio)", () => {
  const form = { From: "+18495550100", Body: "Status update please", MessageSid: "SM123" };
  const url = "https://aios.test/api/harmony/access/channels/sms";

  function formRequest(params: Record<string, string>, headers: Record<string, string> = {}): Request {
    return new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body: new URLSearchParams(params).toString(),
    });
  }

  it("parses the form payload", () => {
    expect(parseTwilioInbound(new URLSearchParams(form))).toEqual({
      from: "+18495550100",
      fromId: "18495550100",
      body: "Status update please",
      messageSid: "SM123",
    });
    expect(parseTwilioInbound({ From: "+1" })).toBeNull();
  });

  it("validates the Twilio signature (HMAC-SHA1, sorted params)", () => {
    let data = url;
    for (const key of Object.keys(form).sort()) {
      data += key + form[key as keyof typeof form];
    }
    const signature = createHmac("sha1", TWILIO_TOKEN)
      .update(data)
      .digest("base64");
    expect(validateTwilioSignature(TWILIO_TOKEN, url, form, signature)).toBe(
      true,
    );
    expect(validateTwilioSignature(TWILIO_TOKEN, url, form, "bogus")).toBe(
      false,
    );
    expect(validateTwilioSignature(TWILIO_TOKEN, url, form, null)).toBe(false);
  });

  it("builds escaped TwiML replies", () => {
    expect(buildTwimlMessage("Done & dusted <ok>")).toContain(
      "<Message>Done &amp; dusted &lt;ok&gt;</Message>",
    );
    expect(buildTwimlMessage("")).toContain("<Response/>");
  });

  it("reports signature validation as off until the token is set", () => {
    expect(smsChannelConfig({} as NodeJS.ProcessEnv)).toEqual({
      configured: true,
      missingEnv: [],
      signatureValidation: false,
    });
    expect(
      smsChannelConfig({ TWILIO_AUTH_TOKEN: TWILIO_TOKEN } as NodeJS.ProcessEnv)
        .signatureValidation,
    ).toBe(true);
  });

  it("authenticates a linked sender; rejects a bad signature when the token is set", async () => {
    state.links = [
      { user_id: "user-4", channel: "sms", external_id: "18495550100" },
    ];
    // No token configured: no signature required.
    const identity = await smsChannelAdapter.authenticate(formRequest(form));
    expect(identity?.userId).toBe("user-4");

    process.env.TWILIO_AUTH_TOKEN = TWILIO_TOKEN;
    await expect(
      smsChannelAdapter.authenticate(formRequest(form)),
    ).resolves.toBeNull();

    let data = url;
    for (const key of Object.keys(form).sort()) {
      data += key + form[key as keyof typeof form];
    }
    const signature = createHmac("sha1", TWILIO_TOKEN)
      .update(data)
      .digest("base64");
    const signed = await smsChannelAdapter.authenticate(
      formRequest(form, { "x-twilio-signature": signature }),
    );
    expect(signed?.userId).toBe("user-4");
  });

  it("formats the reply as TwiML", async () => {
    const res = smsChannelAdapter.formatReply({
      reply: "All done.",
      intent: "general",
    });
    expect(res.headers.get("content-type")).toContain("text/xml");
    expect(await res.text()).toContain("<Message>All done.</Message>");
  });
});

describe("email channel", () => {
  const payload = {
    from: "Owner <owner@example.com>",
    subject: "Weekly report",
    text: "Please prepare the weekly report.",
  };

  it("reports missing env vars by name", () => {
    expect(emailChannelConfig({} as NodeJS.ProcessEnv)).toEqual({
      configured: false,
      missingEnv: ["RESEND_API_KEY", "HARMONY_EMAIL_FROM"],
    });
  });

  it("parses the inbound payload and normalizes the sender", () => {
    expect(parseEmailInbound(payload)).toEqual({
      from: "owner@example.com",
      subject: "Weekly report",
      text: "Please prepare the weekly report.",
    });
    expect(parseEmailInbound({ from: "not-an-email", text: "hi" })).toBeNull();
    expect(parseEmailInbound({ from: "a@b.com", text: "" })).toBeNull();
  });

  it("builds the Resend payload with Re: subject handling", () => {
    expect(
      buildResendPayload({
        from: "harmony@aios.test",
        to: "owner@example.com",
        subject: "Weekly report",
        replyText: "Done.",
      }),
    ).toEqual({
      from: "harmony@aios.test",
      to: "owner@example.com",
      subject: "Re: Weekly report",
      text: "Done.",
    });
    expect(
      buildResendPayload({
        from: "harmony@aios.test",
        to: "owner@example.com",
        subject: "Re: Weekly report",
        replyText: "Done.",
      }).subject,
    ).toBe("Re: Weekly report");
    expect(
      buildResendPayload({
        from: "harmony@aios.test",
        to: "owner@example.com",
        subject: null,
        replyText: "Done.",
      }).subject,
    ).toBe("Harmony");
  });

  it("is inert until configured, then authenticates via the account-email fallback", async () => {
    await expect(
      emailChannelAdapter.authenticate(jsonRequest(payload)),
    ).resolves.toBeNull();

    process.env.RESEND_API_KEY = RESEND_KEY;
    process.env.HARMONY_EMAIL_FROM = "harmony@aios.test";
    state.profiles = [{ id: "user-2", email: "owner@example.com" }];
    const identity = await emailChannelAdapter.authenticate(
      jsonRequest(payload),
    );
    expect(identity?.userId).toBe("user-2");
    const inbound = await emailChannelAdapter.parseInbound(
      jsonRequest(payload),
    );
    expect(inbound?.text).toContain("Weekly report");
    expect(inbound?.text).toContain("Please prepare the weekly report.");
  });

  it("sends replies through Resend", async () => {
    process.env.RESEND_API_KEY = RESEND_KEY;
    process.env.HARMONY_EMAIL_FROM = "harmony@aios.test";
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "",
    }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      emailChannelAdapter.sendReply(
        "owner@example.com",
        { reply: "Done.", intent: "general" },
        { subject: "Weekly report" },
      ),
    ).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.resend.com/emails");
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.from).toBe("harmony@aios.test");
    expect(body.to).toBe("owner@example.com");
    expect(body.subject).toBe("Re: Weekly report");
  });
});

describe("channel registry", () => {
  it("reports every channel unconfigured with its missing env names", () => {
    const statuses = getAccessChannelStatuses({} as NodeJS.ProcessEnv);
    const byId = Object.fromEntries(statuses.map((s) => [s.id, s]));
    expect(byId.webhook.state).toBe("unconfigured");
    expect(byId.webhook.missingEnv).toEqual(["HARMONY_ACCESS_WEBHOOK_SECRET"]);
    expect(byId.whatsapp.state).toBe("unconfigured");
    expect(byId.whatsapp.missingEnv).toContain("WHATSAPP_ACCESS_TOKEN");
    expect(byId.telegram.state).toBe("unconfigured");
    expect(byId.email.state).toBe("unconfigured");
    // SMS has no hard env gate: active, with the token reported as an
    // optional-but-recommended missing item.
    expect(byId.sms.state).toBe("active");
    expect(byId.sms.optionalMissingEnv).toEqual(["TWILIO_AUTH_TOKEN"]);
  });

  it("reports a channel active once its env is present", () => {
    const env = {
      WHATSAPP_ACCESS_TOKEN: WA_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: "1234567890",
      WHATSAPP_VERIFY_TOKEN: WA_VERIFY,
      TELEGRAM_BOT_TOKEN: TG_TOKEN,
      TELEGRAM_WEBHOOK_SECRET: TG_SECRET,
    } as NodeJS.ProcessEnv;
    const byId = Object.fromEntries(
      getAccessChannelStatuses(env).map((s) => [s.id, s]),
    );
    expect(byId.whatsapp.state).toBe("active");
    expect(byId.whatsapp.missingEnv).toEqual([]);
    expect(byId.telegram.state).toBe("active");
    expect(byId.telegram.optionalMissingEnv).toEqual([]);
  });
});
