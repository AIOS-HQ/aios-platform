/**
 * Guardrails for the public Harmony demo chat.
 *
 * The demo is an unauthenticated public endpoint that spends real AI tokens,
 * so it is built to be boring under abuse:
 * - Per-message and per-transcript size caps (this module, pure + tested).
 * - A per-session message cap: once a session has used its messages, the
 *   route answers with a canned "demo limit reached" reply and never calls
 *   the provider again for that session. Enforced two ways: a server-side
 *   per-session counter (the route increments it via the rate-limit store
 *   on every valid turn — authoritative, since the transcript window below
 *   truncates old turns away), plus the transcript check in this module as
 *   a belt-and-braces stop for a single oversized transcript.
 * - Rate limits per IP and per session (route, via @/lib/security/rate-limit).
 * - The transcript the client sends is treated as hostile: roles, types and
 *   lengths are re-validated here, and history is truncated to a hard budget
 *   before it ever reaches the provider prompt.
 */

export const MAX_MESSAGE_CHARS = 600;
export const MAX_HISTORY_MESSAGES = 24;
export const MAX_TRANSCRIPT_CHARS = 8_000;
/** User messages allowed per demo session before the cap reply takes over. */
export const MAX_SESSION_USER_MESSAGES = 15;

export interface DemoMessage {
  role: "user" | "assistant";
  content: string;
}

export type SanitizeResult =
  | { ok: true; messages: DemoMessage[] }
  | { ok: false; error: "invalid_messages" | "empty_message" | "message_too_long" };

/**
 * Validate + normalize a client-supplied transcript. Drops nothing silently:
 * malformed shapes fail closed with a typed error the route maps to a 400.
 */
export function sanitizeHistory(input: unknown): SanitizeResult {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: "invalid_messages" };
  }
  const messages: DemoMessage[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") {
      return { ok: false, error: "invalid_messages" };
    }
    const { role, content } = raw as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant") {
      return { ok: false, error: "invalid_messages" };
    }
    if (typeof content !== "string") {
      return { ok: false, error: "invalid_messages" };
    }
    const trimmed = content.trim();
    if (!trimmed) return { ok: false, error: "empty_message" };
    if (trimmed.length > MAX_MESSAGE_CHARS) {
      return { ok: false, error: "message_too_long" };
    }
    messages.push({ role, content: trimmed });
  }
  // The turn being answered must end with the visitor's message.
  if (messages[messages.length - 1].role !== "user") {
    return { ok: false, error: "invalid_messages" };
  }
  // Truncate to the most recent window within both budgets, keeping the
  // final user message: drop oldest turns first.
  let out = messages.slice(-MAX_HISTORY_MESSAGES);
  let total = out.reduce((n, m) => n + m.content.length, 0);
  while (total > MAX_TRANSCRIPT_CHARS && out.length > 1) {
    total -= out[0].content.length;
    out = out.slice(1);
  }
  return { ok: true, messages: out };
}

/** How many visitor messages this session has already sent. */
export function countUserMessages(messages: DemoMessage[]): number {
  return messages.filter((m) => m.role === "user").length;
}

/** True when the session has used up its demo messages. */
export function isSessionCapped(messages: DemoMessage[]): boolean {
  return countUserMessages(messages) > MAX_SESSION_USER_MESSAGES;
}

/** Session ids are client-generated UUIDs; anything else keys by IP only. */
export function normalizeSessionId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const v = input.trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(v)) return null;
  return v;
}

/** Canned replies for the non-provider outcomes, per visitor language. */
export const DEMO_CANNED = {
  capped: {
    es: "Hasta aquí llega la demostración por esta vez — ya viste cómo responde Harmony. Si quieres esto mismo en el WhatsApp de tu negocio, déjame tus datos en el formulario de la prueba de 10 días y te contacto hoy mismo.",
    en: "That's the end of the demo for this session — you've seen how Harmony answers. If you want this on your own business's WhatsApp, leave your details in the 10-day trial form and I'll reach out today.",
  },
  unavailable: {
    es: "En este momento la demostración en vivo no está disponible. Déjame tus datos en el formulario de la prueba de 10 días y te muestro Harmony funcionando en tu propio número.",
    en: "The live demo isn't available right now. Leave your details in the 10-day trial form and I'll show you Harmony working on your own number.",
  },
} as const;

export function cannedReply(kind: keyof typeof DEMO_CANNED, locale: unknown): string {
  const lang = locale === "en" ? "en" : "es";
  return DEMO_CANNED[kind][lang];
}
