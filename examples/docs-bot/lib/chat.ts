import { createIngramCloud } from "@ingram-cloud/ai-sdk";
import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { z } from "zod";

const LIMIT = 10; // requests per window, per IP
const WINDOW_MS = 60_000;
export const MAX_KEYS = 10_000;
// shortcut: in-memory, per instance; use a shared store when deployed on more than one instance
const hits = new Map<string, number[]>();

export function rateLimited(ip: string, now = Date.now()): boolean {
	if (hits.size >= MAX_KEYS && !hits.has(ip)) {
		for (const [key, times] of hits)
			if (now - times[times.length - 1] >= WINDOW_MS) hits.delete(key);
		if (hits.size >= MAX_KEYS) return true; // full of live keys: refuse new ones
	}
	const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
	// A refused request is not stored, so a flood cannot grow the list.
	const refused = recent.length >= LIMIT;
	if (!refused) recent.push(now);
	hits.set(ip, recent);
	return refused;
}

// The browser resends the whole conversation every turn, so each request is
// bounded here. The body is read with a byte cap, only text parts travel
// upstream, and only the newest turns that fit the budget are kept. Old
// messages are trimmed, never refused, so a long history cannot lock the chat;
// only the newest question is refused if it is too long.
export const MAX_BODY = 100_000; // bytes
export const MAX_QUESTION = 2000; // characters in the newest question
const KEEP_MESSAGES = 10;
const MAX_PARTS = 4;
const MAX_TOTAL = 12_000; // characters sent upstream per request

const Body = z.object({
	messages: z
		.array(
			z.object({
				id: z.string(),
				role: z.enum(["user", "assistant"]),
				parts: z.array(z.looseObject({ type: z.string() })),
			}),
		)
		.min(1),
});
const TextPart = z.object({ type: z.literal("text"), text: z.string() });

export class TooLarge extends Error {}

// Stops reading at MAX_BODY: content-length can be absent or false.
export async function readJson(req: Request): Promise<unknown> {
	const reader = req.body?.getReader();
	if (!reader) return null;
	const decoder = new TextDecoder();
	let size = 0;
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > MAX_BODY) {
			await reader.cancel();
			throw new TooLarge();
		}
		text += decoder.decode(value, { stream: true });
	}
	try {
		return JSON.parse(text + decoder.decode());
	} catch {
		return null;
	}
}

const textOf = (parts: { type: string }[]) =>
	parts
		.flatMap((p) => {
			const t = TextPart.safeParse(p);
			return t.success ? [t.data.text] : [];
		})
		.slice(0, MAX_PARTS)
		.join("\n");

export function prepare(raw: unknown): { messages: UIMessage[] } | { error: string } {
	const body = Body.safeParse(raw);
	if (!body.success) return { error: "That request was not understood." };
	const recent = body.data.messages.slice(-KEEP_MESSAGES).map((m) => ({
		id: m.id,
		role: m.role,
		text: textOf(m.parts),
	}));
	const last = recent[recent.length - 1];
	if (last.role !== "user" || !last.text.trim())
		return { error: "Ask a question first." };
	if (last.text.length > MAX_QUESTION)
		return {
			error: `That question is too long. Keep it under ${MAX_QUESTION} characters.`,
		};

	const kept: typeof recent = [];
	let total = 0;
	for (const m of recent.toReversed()) {
		const text = m.text.slice(0, MAX_QUESTION);
		if (!text) continue;
		total += text.length;
		if (kept.length && total > MAX_TOTAL) break;
		kept.unshift({ ...m, text });
	}
	while (kept[0].role === "assistant") kept.shift();
	return {
		messages: kept.map((m) => ({
			id: m.id,
			role: m.role,
			parts: [{ type: "text" as const, text: m.text }],
		})),
	};
}

export async function handleChat(req: Request) {
	const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
	if (rateLimited(ip))
		return Response.json(
			{
				error: "That was a lot of questions in a minute. Wait a moment, then ask again.",
			},
			{ status: 429 },
		);

	let raw: unknown;
	try {
		raw = await readJson(req);
	} catch {
		return Response.json({ error: "That request was too large." }, { status: 413 });
	}
	const prepared = prepare(raw);
	if ("error" in prepared)
		return Response.json({ error: prepared.error }, { status: 400 });

	// The tenant token stays here. Memory is off on the agent, so one shared smith
	// serves concurrent visitors and the full message list is the only context.
	const { IC_TOKEN, IC_SMITH_ID } = process.env;
	if (!IC_TOKEN || !IC_SMITH_ID)
		return Response.json(
			{ error: "IC_TOKEN and IC_SMITH_ID are not set" },
			{ status: 503 },
		);
	const ingram = createIngramCloud({
		apiKey: IC_TOKEN,
		smithId: IC_SMITH_ID,
		baseURL: process.env.IC_BASE_URL && `${process.env.IC_BASE_URL}/v1`,
	});
	const result = streamText({
		model: ingram(""),
		messages: await convertToModelMessages(prepared.messages),
	});
	return result.toUIMessageStreamResponse();
}
