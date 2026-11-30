// One-time (and rerunnable) setup: a vector store of the public docs, an agent that
// can only search it, and one shared smith. Prints the ids for .env.local.
//
//   bun run setup [docs-dir]   # a folder of *.md files; default: the pages llms.txt lists
import { IngramCloud } from "@ingram-cloud/sdk/client";
import type { ICVectorStoreFile } from "@ingram-cloud/sdk/responses";
import { readdir, readFile } from "node:fs/promises";

const MODEL = process.env.IC_MODEL ?? "openai.gpt-6.1-sol";
const SITE = "https://cloud.ingram.tech";
const STORE_NAME = "docs-bot";
const AGENT_SLUG = "docs-bot";
const SMITH_EXTERNAL_ID = "docs-bot";

// The instructions are public the moment a visitor asks for them: nothing secret here.
const INSTRUCTIONS = `You answer questions about Ingram Cloud from its public documentation, and nothing else.

- Search the documentation with file_search before every answer. Answer only from what it returns.
- End every answer with a "Sources" line citing each page you used as ${SITE}/docs/<slug>, where <slug> is the file name without ".md".
- If the documentation does not cover the question, say so plainly and do not guess.
- If the question is not about Ingram Cloud, decline in one sentence and offer to help with the docs. A declined question gets no "Sources" line.
- Be concise. Use short paragraphs and small code blocks.`;

const token = process.env.IC_TOKEN;
if (!token) throw new Error("Set IC_TOKEN (a tenant-admin token) in .env.local");
const ic = new IngramCloud({ token, baseURL: process.env.IC_BASE_URL });

type Doc = { filename: string; text: string };

async function loadDocs(dir?: string): Promise<Doc[]> {
	if (dir) {
		const names = (await readdir(dir)).filter((n) => n.endsWith(".md"));
		return Promise.all(
			names.map(async (filename) => ({ filename, text: await readFile(`${dir}/${filename}`, "utf8") })),
		);
	}
	const index = await (await fetch(`${SITE}/llms.txt`)).text();
	const urls = [...index.matchAll(/\]\((https:\/\/cloud\.ingram\.tech\/docs\/[\w-]+\.md)\)/g)].map((m) => m[1]);
	return Promise.all(
		urls.map(async (url) => ({ filename: url.split("/").pop()!, text: await (await fetch(url)).text() })),
	);
}

const docs = await loadDocs(process.argv[2] ?? process.env.DOCS_DIR);
if (!docs.length) throw new Error("No docs pages found");

// Store: reuse by name.
const stores = await ic.vectorStores.list({ limit: 100 });
const store = stores.data.find((s) => s.name === STORE_NAME) ?? (await ic.vectorStores.create({ name: STORE_NAME }));

// Files: replace same-named uploads so a rerun refreshes the content.
const existing = await ic.files.list({ limit: 100 });
const names = new Set(docs.map((d) => d.filename));
for (const f of existing.data) if (names.has(f.filename)) await ic.files.delete(f.id);
for (const doc of docs) {
	const file = await ic.files.upload(new Blob([doc.text], { type: "text/markdown" }), { filename: doc.filename });
	await ic.vectorStores.files.create(store.id, { file_id: file.id });
}

// Indexing is asynchronous: wait until every file is searchable or failed.
let files: ICVectorStoreFile[] = [];
for (let i = 0; i < 120; i++) {
	files = (await ic.vectorStores.files.list(store.id, { limit: 100 })).data;
	if (files.every((f) => f.status !== "in_progress")) break;
	await new Promise((r) => setTimeout(r, 2000));
}
const failed = files.filter((f) => f.status !== "completed");
console.error(`indexed ${files.length - failed.length}/${files.length} pages`);
for (const f of failed) console.error(`  ${f.id}: ${f.status} ${f.last_error?.code ?? ""}`);
if (failed.length) throw new Error("Some pages failed indexing");

// Agent: file_search over this store only, memory off so one smith serves every visitor.
const config = {
	instructions: INSTRUCTIONS,
	model: MODEL,
	enabled_hosted_tools: ["file_search"],
	vector_store_ids: [store.id],
	mcp_servers: [],
	auto_memory: false,
};
const agents = await ic.agents.list({ limit: 100 });
let agent = agents.data.find((a) => a.slug === AGENT_SLUG);
agent = agent
	? await ic.agents.update(agent.id, config)
	: await ic.agents.create({ name: "Docs bot", slug: AGENT_SLUG, ...config });
const version = await ic.agents.versions.publish(agent.id, { note: "docs-bot setup" });
await ic.agents.rollout(agent.id, { version: version.version, percent: 100 });

// Smith: one, shared by every visitor.
const smiths = await ic.smiths.list({ external_id: SMITH_EXTERNAL_ID });
const smith =
	smiths.data[0] ?? (await ic.smiths.create({ external_id: SMITH_EXTERNAL_ID, agent_id: agent.id }));

console.log(`IC_SMITH_ID=${smith.id}`);
