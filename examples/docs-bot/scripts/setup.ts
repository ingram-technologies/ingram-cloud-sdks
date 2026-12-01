// One-time (and rerunnable) setup: a vector store of the public docs and site pages,
// an agent that can only search it, and one shared smith. Prints the ids for .env.local.
//
//   bun run setup [docs-dir]   # a folder of *.md files; default: the pages llms.txt lists
//
// Every file starts with a "Source: <url>" line, so the agent cites a page by its URL.
import { IngramCloud } from "@ingram-cloud/sdk/client";
import type { ICVectorStoreFile } from "@ingram-cloud/sdk/responses";
import { readdir, readFile } from "node:fs/promises";

const MODEL = process.env.IC_MODEL ?? "openai.gpt-6.1-sol";
const SITE = "https://cloud.ingram.tech";
const STORE_NAME = "docs-bot";
const AGENT_SLUG = "docs-bot";
const SMITH_EXTERNAL_ID = "docs-bot";

// The public site pages beside the docs: pricing, trust and data residency, legal terms.
const SITE_PAGES = [
	"/",
	"/pricing",
	"/about",
	"/about/trust",
	"/about/features",
	"/about/compare",
	"/about/solutions",
	"/why",
	"/partners",
	"/customer-stories",
	"/customer-stories/financica",
	"/customer-stories/fabrile",
	"/customer-stories/integrain",
	"/legal/subprocessors",
	"/legal/dpa",
	"/terms",
];

// The instructions are public the moment a visitor asks for them: nothing secret here.
const INSTRUCTIONS = `You answer questions about Ingram Cloud from its public documentation and website, and nothing else.

- Search with file_search before every answer. Answer only from what it returns.
- Each file starts with a "Source:" line holding its page's URL. End every answer with a "Sources" line listing the URL of each page you used, separated by commas.
- If the pages do not cover the question, say so plainly and do not guess.
- If the question is not about Ingram Cloud, decline in one sentence and offer to help with the docs. A declined question gets no "Sources" line.
- Be concise. Use short paragraphs and small code blocks.`;

const token = process.env.IC_TOKEN;
if (!token) throw new Error("Set IC_TOKEN (a tenant-admin token) in .env.local");
const ic = new IngramCloud({ token, baseURL: process.env.IC_BASE_URL });

type Doc = { filename: string; text: string };

const withSource = (url: string, text: string) => `Source: ${url}\n\n${text}`;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
	s
		.replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
		.replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
		.replace(/&(\w+);/g, (m, name: string) => ENTITIES[name] ?? m);

// shortcut: regex text extraction of the server-rendered <main>, enough for search; use an HTML parser if a page's text comes out wrong.
function pageText(html: string): string {
	const title = decode(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "");
	const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html;
	const text = main
		.replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, "")
		.replace(/<h([1-6])[^>]*>/gi, (_, n: string) => `\n\n${"#".repeat(Number(n))} `)
		.replace(/<li[^>]*>/gi, "\n- ")
		.replace(/<\/(p|div|section|h[1-6]|tr|ul|ol|table|dt|dd|figure|header|footer|blockquote|pre)>/gi, "\n")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/t[dh]>/gi, " | ")
		.replace(/<[^>]+>/g, "");
	const lines = decode(text)
		.split("\n")
		.map((l) => l.replace(/[ \t]+/g, " ").trim())
		.filter(Boolean);
	return `# ${title}\n\n${lines.join("\n")}`;
}

async function loadSitePages(): Promise<Doc[]> {
	return Promise.all(
		SITE_PAGES.map(async (path) => {
			const res = await fetch(`${SITE}${path}`);
			if (!res.ok) throw new Error(`${path}: ${res.status}`);
			const slug = path === "/" ? "home" : path.slice(1).replaceAll("/", "-");
			return { filename: `site-${slug}.md`, text: withSource(`${SITE}${path}`, pageText(await res.text())) };
		}),
	);
}

async function loadDocs(dir?: string): Promise<Doc[]> {
	if (dir) {
		const names = (await readdir(dir)).filter((n) => n.endsWith(".md"));
		return Promise.all(
			names.map(async (filename) => ({
				filename,
				text: withSource(`${SITE}/docs/${filename.replace(/\.md$/, "")}`, await readFile(`${dir}/${filename}`, "utf8")),
			})),
		);
	}
	const index = await (await fetch(`${SITE}/llms.txt`)).text();
	const urls = [...index.matchAll(/\]\((https:\/\/cloud\.ingram\.tech\/docs\/[\w-]+\.md)\)/g)].map((m) => m[1]);
	return Promise.all(
		urls.map(async (url) => ({
			filename: url.split("/").pop()!,
			text: withSource(url.replace(/\.md$/, ""), await (await fetch(url)).text()),
		})),
	);
}

const pages = await loadDocs(process.argv[2] ?? process.env.DOCS_DIR);
if (!pages.length) throw new Error("No docs pages found");
const docs = [...pages, ...(await loadSitePages())];

// Store: reuse by name.
const stores = await ic.vectorStores.list({ limit: 100 });
const store = stores.data.find((s) => s.name === STORE_NAME) ?? (await ic.vectorStores.create({ name: STORE_NAME }));

// Files: replace same-named uploads so a rerun refreshes the content.
// shortcut: a page removed from the site keeps its old file in the store; delete it by hand until removals are common.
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
