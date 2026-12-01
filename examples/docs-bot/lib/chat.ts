import { createIngramCloud } from "@ingram-cloud/ai-sdk";
import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { z } from "zod";

const LIMIT = 10; // requests per window, per IP
const WINDOW_MS = 60_000;
// shortcut: in-memory, per instance; use a shared store when deployed on more than one instance
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
	const now = Date.now();
	const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
	recent.push(now);
	hits.set(ip, recent);
	return recent.length > LIMIT;
}

// The browser resends the whole conversation every turn, so it is bounded here:
// only text travels upstream, a visitor's message is capped, and only the last
// turns are kept. Earlier assistant replies are trimmed, never refused, so a long
// answer cannot make the next question fail.
const KEEP_MESSAGES = 10;
const TextPart = z.object({ type: z.literal("text"), text: z.string() });
const Body = z.object({
	messages: z
		.array(
			z.discriminatedUnion("role", [
				z.object({
					id: z.string(),
					role: z.literal("user"),
					parts: z
						.array(TextPart.extend({ text: z.string().max(2000) }))
						.min(1)
						.max(4),
				}),
				// An assistant message may carry tool and step parts too; only its text is kept.
				z.object({
					id: z.string(),
					role: z.literal("assistant"),
					parts: z.array(z.looseObject({ type: z.string() })).max(50),
				}),
			]),
		)
		.min(1)
		.max(100),
});

function toUpstream(messages: z.infer<typeof Body>["messages"]): UIMessage[] {
	return messages.slice(-KEEP_MESSAGES).map((m) => ({
		id: m.id,
		role: m.role,
		parts: m.parts.flatMap((p) => {
			const text = TextPart.safeParse(p);
			return text.success
				? [{ type: "text" as const, text: text.data.text.slice(0, 4000) }]
				: [];
		}),
	}));
}

export async function handleChat(req: Request) {
	const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
	if (rateLimited(ip))
		return Response.json({ error: "Too many requests" }, { status: 429 });

	const body = Body.safeParse(await req.json().catch(() => null));
	if (!body.success) return Response.json({ error: "Invalid body" }, { status: 400 });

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
		messages: await convertToModelMessages(toUpstream(body.data.messages)),
	});
	return result.toUIMessageStreamResponse();
}
