# Docs bot

A chatbot that answers questions about Ingram Cloud from its public documentation, built on Ingram Cloud itself. A visitor asks, the agent searches a vector store of the docs with `file_search`, and the reply cites the docs page it used. It is a small teaching example: a setup script, one chat component, one server module.

## How it works

- `scripts/setup.ts` uploads the docs pages to a vector store, creates an agent that can only search that store, and creates one shared smith for it.
- `lib/chat.ts` is the server logic: it validates the request, rate-limits by IP, and streams the smith's reply with `@ingram-cloud/ai-sdk`. `app/api/chat/route.ts` only wraps it.
- `components/docs-chat.tsx` is the chat UI (`useChat`). It takes the route path as a prop, inherits its colors and font, and sizes to its container, so you can drop it into another page.

## Safety choices

- Public docs only: the knowledge base holds nothing private.
- The agent's instructions are assumed public: visitors will make it recite them, so they hold nothing secret.
- Search-only tool: the agent has `file_search` over one store and no MCP servers, connections or other hosted tools.
- The token stays on the server and never reaches the browser.
- Requests are rate-limited per IP. The body is read with a byte cap, and each request is trimmed to the last few messages and a character budget, assistant messages included, so a visitor cannot send the model an oversized prompt. A too-long newest question is refused with a reason; old history is trimmed, never refused.
- Rate limit key: the first `x-forwarded-for` entry. That is only trustworthy behind a proxy that sets the header (Vercel does); anywhere else a visitor can pick it, which gets around the limit and can fill the counters so that new visitors are refused for a minute. There, take the address from your own proxy instead. The counters are in memory, per instance, and capped at 10,000 keys.
- Set a project budget in the Ingram Cloud console so runs are blocked past it, whatever the traffic.
- Memory is off (`auto_memory: false`). The visitor's browser sends the full conversation each turn, so one shared smith can serve concurrent visitors without sharing anything between them.

## Setup

1. `bun install`
2. Copy `.env.example` to `.env.local` and set `IC_TOKEN` to a tenant-admin token for your project. For a local API, also set `IC_BASE_URL`.
3. `bun run setup`, then put the `IC_SMITH_ID` it prints in `.env.local`. Rerunning uploads the docs again, then deletes only the files an earlier run uploaded (names start with `docs-bot--`), updates the agent and reuses the smith. It is safe to rerun after a failure.

Setup indexes the docs pages `https://cloud.ingram.tech/llms.txt` lists and the public site pages named in `SITE_PAGES` (pricing, trust, legal). `bun run setup ./docs` takes the docs from a local folder of `*.md` files instead. `IC_MODEL` picks the agent's model.

## Run

```bash
bun run dev
```

Open <http://localhost:3000>.

## Deploy

The chat route only starts runs, so do not deploy the token you ran setup with. Mint a key limited to `runs:write` and set that as `IC_TOKEN` on the server:

```bash
# Authorization: tenant-admin token (server-side only)
curl https://api.cloud.ingram.tech/v1/tenant/tokens \
  -H "Authorization: Bearer $IC_TOKEN" \
  -H "IC-Api-Version: 2026-05-01" \
  -H "Content-Type: application/json" \
  -d '{ "scope": "admin", "permissions": ["runs:write"], "name": "docs bot" }'
```

It does not expire, and it cannot read or change files, agents, smiths or tokens. It can still start a run on any smith in its project, so give the bot a project of its own. A smith token would be bound to the one smith, but it lasts at most 24 hours.

`bun run typecheck` checks the types and `bun run test` runs the request-limit tests.

Use a shared store for the rate limit when you deploy on more than one instance.
