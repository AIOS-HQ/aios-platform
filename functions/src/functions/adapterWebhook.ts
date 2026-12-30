/**
 * HTTP-triggered adapter webhook receiver (Azure Functions v4 model).
 *
 * Route: POST /api/webhooks/{channel}   channel ∈ webhook | whatsapp |
 * telegram | sms | email.
 *
 * authLevel is "anonymous" ON PURPOSE: authentication is the platform's
 * own shared-secret header (x-harmony-channel-secret), exactly as on the
 * production web route — a function key would be a second, divergent auth
 * scheme, and bridges already speak the header convention. All decision
 * logic lives in ../core.ts; this file only adapts the request.
 */

import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";

import { handleAdapterWebhook, WEBHOOK_SECRET_HEADER } from "../core";
import { createServiceBusSender } from "../serviceBus";

export async function adapterWebhook(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const channel = request.params.channel ?? "webhook";
  const rawBody = await request.text();
  const outcome = await handleAdapterWebhook(
    {
      channel,
      secretHeader: request.headers.get(WEBHOOK_SECRET_HEADER),
      rawBody,
      configuredSecret: process.env.HARMONY_ACCESS_WEBHOOK_SECRET,
    },
    createServiceBusSender(),
  );
  if (outcome.status === 202) {
    context.log("harmony access webhook accepted", { channel, eventId: outcome.body.eventId });
  } else {
    context.log("harmony access webhook rejected", { channel, status: outcome.status, error: outcome.body.error });
  }
  return { status: outcome.status, jsonBody: outcome.body };
}

app.http("adapterWebhook", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "webhooks/{channel}",
  handler: adapterWebhook,
});
