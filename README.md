# bunq

A TypeScript monorepo for a focused, read-only bunq finance integration.

## Packages

- `bunq-api`: an Effect-powered bunq API SDK.
- `bunq-mcp`: an MCP server built exclusively on `bunq-api`.

The first release is limited to authentication, users, monetary accounts, balances, and
executed payment history. Creating payments and every other write operation are out of scope.

## Development

```sh
pnpm install
pnpm check
pnpm build
```

Turborepo caches package tasks and builds dependencies before their consumers.

## MCP server

`bunq-mcp` uses MCP protocol `2026-07-28` over stateless Streamable HTTP. Every request
gets a fresh MCP server instance; there is no initialization handshake, protocol session,
or `Mcp-Session-Id`.

```sh
docker compose up --build -d bunq-mcp
```

- MCP endpoint: `http://127.0.0.1:8200/mcp`
- Health endpoint: `http://127.0.0.1:8200/healthz`

The server exposes four bounded, read-only tools:

- `bunq_connections_list`
- `bunq_users_list`
- `bunq_monetary_accounts_list`
- `bunq_payments_list`

Every aggregate result reports attempted connections, successful connections, and failures.
The server never hides a missing personal or business connection behind a complete result.

### Configure connections

1. Copy `config/bunq.example.json` to `config/bunq.json` and edit the named connections.
2. Put each bunq API key in the secret file named by its `apiKeyFile` value.
3. Create the MCP bearer secret with `openssl rand -hex 32 > secrets/bunq_mcp_token`.
4. Copy `.env.example` to `.env`, then run `docker compose up --build -d bunq-mcp`.

The example manifest expects these files:

```text
secrets/bunq_personal_api_key
secrets/bunq_business_api_key
secrets/bunq_mcp_token
```

The first successful start registers one bunq device per connection. It stores each private
authentication context in the `bunq-state` Docker volume. API keys stay in the mounted secrets
directory and are never copied into those context files.

Send `Authorization: Bearer <token>` on every `/mcp` request. `/healthz` stays public.

The Docker build prunes the monorepo before dependency installation. Unrelated workspace
changes therefore do not invalidate the dependency layer.

## bunq-api

`bunq-api` keeps Effect inside the package and returns ordinary Promises:

```ts
import { createBunqClient } from "@mia-riezebos/bunq-api";

const client = await createBunqClient({
  connectionId: "personal",
  environment: "sandbox",
  apiKey: process.env.BUNQ_API_KEY!,
  contextFile: "./state/personal.json",
  deviceDescription: "my finance reader",
});

const users = await client.listUsers();
const accounts = await client.listMonetaryAccounts({ userId: users[0]!.id });
```

Start in `sandbox`; switch a connection to `production` only after its isolated state path and
secret file are correct.

Production API keys can control real money even though this project exposes only reads. Keep
the service on a trusted network and protect both the API-key files and state volume.
