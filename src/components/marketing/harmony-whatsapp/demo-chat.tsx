"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2, SendHorizonal } from "lucide-react";
import { HarmonyAvatar } from "@/components/brand/harmony-logo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** One id per mounted demo widget = one demo session for the server caps. */
function newSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `demo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The public "Try Harmony" live demo: a WhatsApp-style conversation with the
 * scoped demo endpoint (/api/harmony-demo/chat). The visitor plays a customer
 * of the fictional sample agency; Harmony answers as that agency's clerk.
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
  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: "assistant", content: t("demo.greeting") },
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

  const chips = [t("demo.chipPrices"), t("demo.chipViewing"), t("demo.chipFinancing")];

  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
      {/* Chat header — the sample agency, WhatsApp-style */}
      <div className="flex items-center gap-3 border-b bg-emerald-700 px-4 py-3 text-white">
        <HarmonyAvatar className="size-10 shrink-0" title={t("demo.agencyName")} />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{t("demo.agencyName")}</p>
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
  );
}
