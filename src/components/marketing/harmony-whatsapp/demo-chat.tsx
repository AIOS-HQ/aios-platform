"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2, SendHorizonal } from "lucide-react";
import { HarmonyAvatar } from "@/components/brand/harmony-logo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DemoVertical } from "@/lib/harmony/demo/profiles";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Picker order + the catalog segment each vertical's copy lives under. */
const VERTICAL_ORDER: { id: DemoVertical; key: string }[] = [
  { id: "real_estate", key: "realEstate" },
  { id: "retail", key: "retail" },
  { id: "services", key: "services" },
  { id: "restaurant", key: "restaurant" },
];

/** One id per mounted demo widget = one demo session for the server caps. */
function newSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `demo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The public "Try Harmony" live demo: a WhatsApp-style conversation with the
 * scoped demo endpoint (/api/harmony-demo/chat). The visitor first picks a
 * business type; Harmony then answers as the clerk of the fictional sample
 * business for that vertical (real estate, colmado, salon, restaurant).
 * Switching the picker starts a FRESH conversation — new session id, new
 * transcript seeded with that business's greeting — so verticals never mix
 * and each one gets its own server-side session cap.
 *
 * The component is a thin shell: all state lives in the transcript it sends
 * each turn, and every guardrail (rate limits, session cap, scoping) is
 * enforced server-side. When the endpoint reports the session cap or an
 * unavailable provider, the canned reply arrives as a normal Harmony message
 * and — on cap — the input locks and points at the trial form.
 */
export function DemoChat() {
  const t = useTranslations("harmonyWhatsapp");
  const locale = useLocale();
  const [vertical, setVertical] = useState<DemoVertical>("real_estate");
  const profileKey =
    VERTICAL_ORDER.find((v) => v.id === vertical)?.key ?? "realEstate";
  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: "assistant", content: t("demo.profiles.realEstate.greeting") },
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [capped, setCapped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<string>("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  function switchVertical(next: DemoVertical, nextKey: string) {
    if (next === vertical || sending) return;
    setVertical(next);
    // Fresh conversation: new session id (fresh server caps) and a
    // transcript seeded only with the new business's greeting.
    sessionRef.current = newSessionId();
    setMessages([
      { role: "assistant", content: t(`demo.profiles.${nextKey}.greeting`) },
    ]);
    setInput("");
    setCapped(false);
    setError(null);
  }

  async function send(text: string) {
    const value = text.trim();
    if (!value || sending || capped) return;
    if (!sessionRef.current) sessionRef.current = newSessionId();
    const history: ChatMessage[] = [...messages, { role: "user", content: value }];
    setMessages(history);
    setInput("");
    setError(null);
    setSending(true);
    try {
      const res = await fetch("/api/harmony-demo/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sessionRef.current,
          locale,
          vertical,
          messages: history,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        reply?: string;
        capped?: boolean;
      } | null;
      if (!res.ok || !data?.ok || typeof data.reply !== "string") {
        throw new Error("demo request failed");
      }
      setMessages([...history, { role: "assistant", content: data.reply }]);
      if (data.capped) setCapped(true);
    } catch {
      setError(t("demo.errorRetry"));
    } finally {
      setSending(false);
    }
  }

  const chips = [
    t(`demo.profiles.${profileKey}.chip1`),
    t(`demo.profiles.${profileKey}.chip2`),
    t(`demo.profiles.${profileKey}.chip3`),
  ];

  return (
    <div>
      {/* Business-type picker — switching restarts the demo for that business */}
      <div className="mb-4">
        <p className="mb-2 text-sm font-medium">{t("demo.pickerLabel")}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("demo.pickerLabel")}>
          {VERTICAL_ORDER.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => switchVertical(v.id, v.key)}
              disabled={sending}
              aria-pressed={vertical === v.id}
              className={cn(
                "rounded-full border px-3.5 py-1.5 text-sm font-medium transition disabled:opacity-50",
                vertical === v.id
                  ? "border-emerald-700 bg-emerald-700 text-white"
                  : "border-emerald-700/30 bg-emerald-700/5 text-emerald-800 hover:bg-emerald-700/10 dark:text-emerald-300",
              )}
            >
              {t(`demo.verticals.${v.key}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        {/* Chat header — the selected sample business, WhatsApp-style */}
        <div className="flex items-center gap-3 border-b bg-emerald-700 px-4 py-3 text-white">
          <HarmonyAvatar
            className="size-10 shrink-0"
            title={t(`demo.profiles.${profileKey}.name`)}
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">
              {t(`demo.profiles.${profileKey}.name`)}
            </p>
            <p className="flex items-center gap-1.5 text-xs text-emerald-100">
              <span className="size-2 rounded-full bg-emerald-300" aria-hidden="true" />
              {t("demo.agencyStatus")}
            </p>
          </div>
        </div>

        {/* Transcript */}
        <div
          ref={scrollRef}
          className="h-96 space-y-2 overflow-y-auto bg-muted/40 px-3 py-4 sm:px-4"
          aria-live="polite"
        >
          {messages.map((m, i) => (
            <div
              key={i}
              className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}
            >
              <div
                className={cn(
                  "max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-sm",
                  m.role === "user"
                    ? "rounded-br-md bg-emerald-600 text-white"
                    : "rounded-bl-md bg-background text-foreground",
                )}
              >
                {m.content}
              </div>
            </div>
          ))}
          {sending ? (
            <div className="flex justify-start">
              <div className="flex items-center gap-2 rounded-2xl rounded-bl-md bg-background px-3.5 py-2.5 text-sm text-muted-foreground shadow-sm">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                {t("demo.sending")}
              </div>
            </div>
          ) : null}
        </div>

        {/* Suggestion chips */}
        {!capped ? (
          <div className="flex flex-wrap gap-2 border-t px-3 py-3 sm:px-4">
            {chips.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => void send(chip)}
                disabled={sending}
                className="rounded-full border border-emerald-700/30 bg-emerald-700/5 px-3 py-1.5 text-xs font-medium text-emerald-800 transition hover:bg-emerald-700/10 disabled:opacity-50 dark:text-emerald-300"
              >
                {chip}
              </button>
            ))}
          </div>
        ) : null}

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
          className="border-t px-3 py-3 sm:px-4"
        >
          <div className="flex items-center gap-2">
            <label htmlFor="harmony-demo-input" className="sr-only">
              {t("demo.placeholder")}
            </label>
            <input
              id="harmony-demo-input"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t("demo.placeholder")}
              maxLength={600}
              disabled={sending || capped}
              className="h-11 flex-1 rounded-full border border-input bg-transparent px-4 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Button
              type="submit"
              size="icon"
              disabled={sending || capped || !input.trim()}
              className="size-11 shrink-0 rounded-full bg-emerald-600 hover:bg-emerald-600/90"
              aria-label={t("demo.send")}
            >
              {sending ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <SendHorizonal className="size-4" aria-hidden="true" />
              )}
            </Button>
          </div>
          {error ? (
            <p className="mt-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        {t(`demo.profiles.${profileKey}.disclaimer`)}
      </p>
    </div>
  );
}
