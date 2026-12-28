import "server-only";

import type { ChannelConfig, HarmonyChannelAdapter } from "../types";
import { emailChannelAdapter, emailChannelConfig } from "./email";
import { smsChannelAdapter, smsChannelConfig } from "./sms";
import { telegramChannelAdapter, telegramChannelConfig } from "./telegram";
import { webhookChannelAdapter } from "./webhook";
import { whatsappChannelAdapter, whatsappChannelConfig } from "./whatsapp";

/**
 * Portable Harmony — channel registry.
 *
 * Every channel adapter implementing the HarmonyChannelAdapter
 * contract is registered here, with the env-configuration state the
 * app surfaces use to report each channel as:
 *
 * - "active":      configured; the channel authenticates and serves.
 * - "unconfigured": available but inert — the env vars in `missingEnv`
 *   (names only, never values) are what the operator still must supply.
 *   This mirrors each adapter's own discipline: unconfigured adapters
 *   authenticate nobody and their routes answer 503.
 *
 * The generic webhook channel predates this registry; its config state
 * is the presence of HARMONY_ACCESS_WEBHOOK_SECRET, exactly as its
 * adapter checks it. SMS is the one channel with no hard env gate (its
 * TwiML reply path needs no credentials); its status instead reports
 * whether Twilio signature validation is on.
 */

export type AccessChannelId =
  | "webhook"
  | "whatsapp"
  | "telegram"
  | "sms"
  | "email";

export interface AccessChannelStatus {
  id: AccessChannelId;
  state: "active" | "unconfigured";
  /** Env var names (never values) still required to activate. */
  missingEnv: string[];
  /** Optional hardening that is available but not enabled. */
  optionalMissingEnv: string[];
}

export const accessChannelAdapters: Record<
  AccessChannelId,
  HarmonyChannelAdapter
> = {
  webhook: webhookChannelAdapter,
  whatsapp: whatsappChannelAdapter,
  telegram: telegramChannelAdapter,
  sms: smsChannelAdapter,
  email: emailChannelAdapter,
};

function webhookChannelConfig(
  env: NodeJS.ProcessEnv = process.env,
): ChannelConfig {
  const configured = Boolean(env.HARMONY_ACCESS_WEBHOOK_SECRET);
  return {
    configured,
    missingEnv: configured ? [] : ["HARMONY_ACCESS_WEBHOOK_SECRET"],
  };
}

const CONFIG_READERS: Record<AccessChannelId, (env: NodeJS.ProcessEnv) => ChannelConfig> = {
  webhook: webhookChannelConfig,
  whatsapp: whatsappChannelConfig,
  telegram: telegramChannelConfig,
  sms: (env) => smsChannelConfig(env),
  email: emailChannelConfig,
};

/** Optional-but-recommended env per channel (reported, never required). */
const OPTIONAL_ENV: Record<AccessChannelId, string[]> = {
  webhook: [],
  whatsapp: ["WHATSAPP_APP_SECRET"],
  telegram: ["TELEGRAM_WEBHOOK_SECRET"],
  sms: ["TWILIO_AUTH_TOKEN"],
  email: ["HARMONY_EMAIL_WEBHOOK_SECRET"],
};

export function getAccessChannelStatuses(
  env: NodeJS.ProcessEnv = process.env,
): AccessChannelStatus[] {
  return (Object.keys(CONFIG_READERS) as AccessChannelId[]).map((id) => {
    const config = CONFIG_READERS[id](env);
    return {
      id,
      state: config.configured ? "active" : "unconfigured",
      missingEnv: config.missingEnv,
      optionalMissingEnv: OPTIONAL_ENV[id].filter((name) => !env[name]),
    };
  });
}

export function getAccessChannelStatus(
  id: AccessChannelId,
  env: NodeJS.ProcessEnv = process.env,
): AccessChannelStatus {
  const status = getAccessChannelStatuses(env).find((s) => s.id === id);
  // The registry covers every AccessChannelId, so this cannot miss.
  return status as AccessChannelStatus;
}
