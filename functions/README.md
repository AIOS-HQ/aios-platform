# Harmony adapter webhook receiver — Azure Functions

The Imagine Cup qualification plan's slot 10: an Azure Functions app that
hosts the Harmony portable adapters' webhook ingress. This is a **separate
deployment unit** from the platform (its own `package.json`, its own build);
it shares no code with the platform by import — the contracts it mirrors
are pinned by the platform repo's unit tests
(`tests/unit/harmony-access-function.test.ts`).

## What it does

`POST /api/webhooks/{channel}` (channel ∈ `webhook | whatsapp | telegram |
sms | email`):

1. **Verifies** the caller with the platform's existing bridge convention —
   header `x-harmony-channel-secret` compared (timing-safe) against the
   `HARMONY_ACCESS_WEBHOOK_SECRET` app setting. No new auth scheme was
   invented. With the secret unset the receiver is **inert**: every call
   answers 401, exactly like the production adapter.
2. **Parses** the bridge payload with the production contract
   (`{ userId, companyId?, text, agent?, externalRef? }`), mirroring the
   production route's decision order: auth/userId failures → 401, missing
   text → 400, unknown channel → 404.
3. **Enqueues** the verified message onto the event-mesh Service Bus topic
   as a platform-shaped event envelope (`workforce.message.sent`, the type
   the a2a layer already publishes for message dispatches), with the
   envelope's idempotency key as the broker `messageId` — deterministic
   from the bridge's `externalRef`, so a bridge retry is recognizable by
   the same key at the consumer (the deployed topic is partitioned, and
   Service Bus offers no duplicate detection on partitioned entities, so
   there is no broker-side drop — dedupe is a consumer responsibility,
   as it is for every at-least-once flow in the platform).
4. Answers **202 Accepted** with `{ ok, channel, eventId, status }`.
   Enqueue failure → 502 (bridge should retry); bus not configured → 503.

## What remains to connect (read before pointing bridges at it)

This receiver is the ingress half. The production ingress it complements
is **synchronous**: `POST /api/harmony/access/channels/*` on the web app
authenticates, creates the work item, runs Harmony, and returns the reply
in the HTTP response. Moving ingress here changes that shape, and the
following are deliberately NOT faked:

1. **No consumer yet processes enqueued access messages.** The workforce
   dispatcher consumes `workforce.task.created` and `approval.resolved`;
   a `workforce.message.sent` arriving on the dispatcher subscription is
   completed-and-dropped by the mesh adapter's type filter. The remaining
   work is a worker-side consumer for access messages (create the work
   item + run the `handleAccessMessage` flow), OR a bridge from that
   consumer to the existing web route. Until it exists, bridges must keep
   posting to the web app routes.
2. **The reply path becomes asynchronous.** Channel adapters for WhatsApp
   / Telegram / SMS / Email can send replies through their provider APIs,
   so an async reply is possible for them. The generic `webhook` channel
   cannot: its reply IS the HTTP response. It stays on the web route
   until a callback convention is defined.
3. **Provider-native verification stays on the web app.** Meta's
   verify-token GET handshake and payload signatures, Telegram's secret
   token, etc. are verified by the platform's per-channel routes today.
   This receiver implements only the bridge shared-secret convention —
   the same trust model as the platform's generic webhook channel.
4. **companyId resolution stays platform-side.** The web route resolves a
   missing companyId from the database; this function has no database
   access by design and enqueues companyId as provided (possibly null)
   for the future consumer to resolve, as the platform does.
5. **Subscription timing.** Service Bus topics only deliver to
   subscriptions that exist when a message is published. Create the
   access consumer's subscription on the topic BEFORE bridges start
   posting here, or early messages land only in pre-existing
   subscriptions.

## App settings (Function App)

| Setting | Value |
|---|---|
| `FUNCTIONS_WORKER_RUNTIME` | `node` |
| `FUNCTIONS_EXTENSION_VERSION` | `~4` |
| Node.js version | **26 LTS** — on Flex Consumption this is a property of the Function App definition, NOT an app setting (there is no `WEBSITE_NODE_DEFAULT_VERSION` on Flex; do not add one) |
| `AzureWebJobsStorage` | Connection string for the existing storage account (`aioshqstorage`) — set by the platform when the app was created against it. Flex also keeps its deployment storage in this account; do not repoint it |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` | Set automatically when the app was linked to its App Insights resource, **`aios-insights`** (created for this app by the portal flow — distinct from the worker's `aios-appinsights-eastus`) |
| `HARMONY_ACCESS_WEBHOOK_SECRET` | The SAME value as the platform's `HARMONY_ACCESS_WEBHOOK_SECRET` (the value in the protected workspace secret file — never copy it into source or this repo) |
| `AZURE_SERVICE_BUS_CONNECTION_STRING` | Namespace connection string for `aiosr1deveastusmsg01` (Send permission suffices for this app) |
| `AZURE_SERVICE_BUS_TOPIC` | The topic the mesh consumes from. **Must match the worker's `AIOS_EVENT_MESH_AZURE_SERVICEBUS_TOPIC`.** Default in code: `aios-r1-dev-execution-topic` (the deployed topic on `aiosr1deveastusmsg01`, portal-verified 2026-12-30) |

## The Function App as created (portal-verified 2026-12-30)

- **Name:** `aios-adapter-webhooks`, Running, East US, Linux. Default
  domain: `aios-adapter-webhooks-fmabebf0f3dagqb4.eastus-01.azurewebsites.net`.
- **Plan: Flex Consumption** — classic Consumption (Y1) was unavailable
  (subscription quota 0 in East US). Flex is still serverless consumption
  billing, but deployment differs from classic Consumption:
  - Publish a **ready-to-run package built locally, including production
    `node_modules`** (`npm ci --omit=dev` before publishing). Flex has no
    remote (Oryx/Kudu) build for Node, and the classic
    `WEBSITE_RUN_FROM_PACKAGE` flow does not apply — Core Tools
    `func azure functionapp publish` (One Deploy / zip) is the path.
  - The Node.js version lives in the app definition, not in app settings
    (no `WEBSITE_NODE_DEFAULT_VERSION` on Flex).
  - `AzureWebJobsStorage` also backs Flex's deployment storage, so the
    storage account (`aioshqstorage`) is load-bearing even at zero traffic.
- **Storage:** `AzureWebJobsStorage` → the existing `aioshqstorage`
  account, as assumed.
- **App Insights:** linked to a NEW resource named **`aios-insights`**,
  created for this app by the portal flow. The worker's App Insights
  remains `aios-appinsights-eastus` — telemetry for this app lands in
  `aios-insights`; do not confuse the two when reading dashboards.
- No exotic requirements: no VNet, no Premium features, no managed
  identity needed (connection strings are used, matching the worker's
  activation shape).

## Node.js 26 compatibility — SUPPORTED, no code changes needed

The app was created on **Node.js 26 LTS** (Node 20 was not offered in the
portal; the highest available LTS was taken). Verdict after checking the
v4 model against it:

- Microsoft Learn lists Node.js 26 as **GA on Linux** for the v4
  programming model (supported until 2029-04-30) and recommends it for
  new production apps on Linux. This app is Linux + Flex Consumption —
  exactly the supported combination. (On Windows, Node 26 is only
  preview; if this app were ever moved to Windows, retarget it to
  Node 24 in the portal — 24 and 22 were both offered at creation.)
- The installed `@azure/functions` **4.17.1** declares
  `engines: node >=20` with no upper bound, and `@azure/service-bus`
  7.10.0 requires `node >=22` — both satisfied by Node 26. Nothing in
  the compiled output uses runtime-specific APIs beyond those packages.
- This package's own `engines` floor was raised to `>=22` to match the
  strictest dependency (it claimed `>=20`, which `@azure/service-bus`
  7.10 no longer permits). `@types/node` stays at `^20`: it is
  compile-time only and the build is unaffected.
- Local verification on this VM runs under Node 24 (the installed
  toolchain); `tsc` output is plain CommonJS and version-agnostic, and
  the platform unit tests exercise the same compiled contracts.

## Develop / deploy

```bash
cd functions
npm install
npm run build          # tsc → dist/ (package.json "main" globs dist/src/functions/*.js)
cp local.settings.json.example local.settings.json   # fill values locally only
npm start              # func start (Azure Functions Core Tools)
```

Deploy to the Flex Consumption app (see "as created" above — the package
must be ready-to-run, production `node_modules` included):

```bash
cd functions
npm ci --omit=dev      # production node_modules ship inside the package
npm run build          # tsc → dist/
func azure functionapp publish aios-adapter-webhooks
```

Unit tests run in the platform repo suite:
`tests/unit/harmony-access-function.test.ts`
covers verification, payload hand-off, envelope shape, and failure modes
against fakes — no live Azure needed.
