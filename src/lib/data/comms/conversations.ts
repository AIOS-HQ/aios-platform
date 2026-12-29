import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";
import type { Conversation, ConversationStatus } from "@/types/database";

export async function listConversations(opts?: {
  status?: ConversationStatus;
  channelId?: string;
  userId?: string;
}): Promise<Conversation[]> {
  // Workforce-resolved client: RLS client in the web app; service-role admin
  // client in the standalone worker, where callers MUST pass userId (the
  // Auditor does) because the admin client bypasses RLS.
  const supabase = await createWorkforceClient();
  let q = supabase.from("conversations").select("*");
  if (opts?.userId) q = q.eq("user_id", opts.userId);
  if (opts?.status) q = q.eq("status", opts.status);
  if (opts?.channelId) q = q.eq("channel_id", opts.channelId);
  const { data, error } = await q
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (error) console.error("[data/comms/conversations] listConversations", error);
  return (data as Conversation[] | null) ?? [];
}

export async function getConversation(
  id: string,
): Promise<Conversation | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("conversations")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) console.error("[data/comms/conversations] getConversation", error);
  return (data as Conversation | null) ?? null;
}
