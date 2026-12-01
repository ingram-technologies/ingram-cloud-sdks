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
- Requests are rate-limited per IP and the body is validated with Zod and size-bounded.
- Set a project budget in the Ingram Cloud console so runs are blocked past it, whatever the traffic.
- Memory is off (`auto_memory: false`). The visitor's browser sends the full conversation each turn, so one shared smith can serve concurrent visitors without sharing anything between them.

## Setup

1. `bun install`
2. Copy `.env.example` to `.env.local` and set `IC_TOKEN` to a tenant-admin token for your project. For a local API, also set `IC_BASE_URL`.
3. `bun run setup`, then put the `IC_SMITH_ID` it prints in `.env.local`. Rerunning refreshes the docs and the agent and reuses the smith.

Setup indexes the docs pages `https://cloud.ingram.tech/llms.txt` lists and the public site pages named in `SITE_PAGES` (pricing, trust, legal). `bun run setup ./docs` takes the docs from a local folder of `*.md` files instead. `IC_MODEL` picks the agent's model.

## Run

```bash
bun run dev
```

Open <http://localhost:3000>.

`bun run typecheck` checks the types.

The rate limit is in memory, per instance. Use a shared store when you deploy on more than one instance.
