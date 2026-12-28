/**
 * Portable Harmony — channel-agnostic access layer types.
 *
 * Harmony (same identity, same Julius memory, same workforce) must be
 * reachable beyond the AIOS web app. This module defines the contract
 * every channel implements; the web UI remains one channel among several,
 * not the definition of Harmony.
 *
 * Auth model (see ./auth.ts):
 * - "session" mode: the Supabase cookie session, exactly as the web app.
 *   Full capability, including the canonical conversational brain
 *   (runOperator) and approval decisions.
 * - "bearer" mode: a Supabase Auth access token (JWT) presented by an
 *   external client (mobile app, desktop client, another service that
 *   signed the user in with Supabase Auth). Identity is validated with the
 *   service-role client and every query is explicitly user-scoped, the
 *   same pattern as the autonomy tick route. Bearer mode v1 executes
 *   governed work (work-item path) and can LIST pending approvals;
 *   approval DECISIONS require a session in v1, because the approval
 *   data-access layer is RLS/cookie-scoped throughout the codebase.
 * - "bridge" mode: a trusted server-to-server channel bridge (see the
 *   webhook adapter) authenticated by a shared secret; the bridge is
 *   responsible for linking its external identities to AIOS user ids.
 */

export type AccessMode = "session" | "bearer" | "bridge";

export interface AccessIdentity {
  userId: string;
  companyId: string | null;
  mode: AccessMode;
  /** Channel that produced this identity, e.g. "web", "api", "webhook". */
  channel: string;
}

export interface AccessInboundMessage {
  text: string;
  /** Optional specialist to address instead of Harmony (session mode). */
  agent?: string | null;
  /** Channel-side reference for correlation (message id, thread id, …). */
  externalRef?: string | null;
}

export interface AccessReply {
  reply: string;
  intent: string;
  actionTaken?: { type: string; label: string } | null;
  /** Execution outcome when the turn ran governed work (bearer/bridge). */
  outcome?: "completed" | "awaiting_approval" | "blocked" | null;
  workItemId?: string | null;
}

/**
 * A channel adapter translates between a channel's wire format and the
 * access layer. Implementations must never fabricate an identity: when
 * authentication fails, `authenticate` returns null and the route answers
 * 401/503 without touching Harmony.
 */
export interface HarmonyChannelAdapter {
  readonly id: string;
  authenticate(request: Request): Promise<AccessIdentity | null>;
  parseInbound(request: Request): Promise<AccessInboundMessage | null>;
  formatReply(reply: AccessReply): Response;
}

/**
 * Outbound channels (WhatsApp, Telegram, email) cannot return Harmony's
 * reply in the webhook HTTP response — the platform expects a bare
 * acknowledgement and delivers messages through its own API. Adapters
 * for those channels additionally expose:
 *
 * - `recipientOf`: the channel-side address (phone number, chat id,
 *   email address) the reply must be delivered to, extracted from the
 *   inbound request.
 * - `sendReply`: deliver the reply through the channel's API. Returns
 *   false when delivery fails or the channel is unconfigured; the route
 *   still acknowledges the webhook (execution is not idempotent across
 *   platform retries, so a failed delivery is logged, never retried by
 *   inviting a duplicate instruction).
 *
 * `formatReply` on an outbound adapter returns the platform
 * acknowledgement response.
 */
export interface OutboundChannelAdapter extends HarmonyChannelAdapter {
  recipientOf(request: Request): Promise<string | null>;
  sendReply(
    recipient: string,
    reply: AccessReply,
    context?: { subject?: string | null },
  ): Promise<boolean>;
}

/** Env-configuration state for a channel: which variables are missing. */
export interface ChannelConfig {
  configured: boolean;
  /** Names (never values) of the env vars the channel still needs. */
  missingEnv: string[];
}
