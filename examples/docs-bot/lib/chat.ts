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

// Bounds what a visitor can send: the whole conversation travels every turn.
const Body = z.object({
	messages: z
		.array(
			z.object({
				id: z.string(),
				role: z.enum(["user", "assistant"]),
				parts: z.array(z.object({ type: z.string(), text: z.string().max(2000).optional() }).loose()).max(20),
			}),
		)
		.min(1)
		.max(20),
});

export async function handleChat(req: Request) {
	const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
	if (rateLimited(ip)) return Response.json({ error: "Too many requests" }, { status: 429 });

	const body = Body.safeParse(await req.json().catch(() => null));
	if (!body.success) return Response.json({ error: "Invalid body" }, { status: 400 });

	// The tenant token stays here. Memory is off on the agent, so one shared smith
	// serves concurrent visitors and the full message list is the only context.
	const ingram = createIngramCloud({
		apiKey: process.env.IC_TOKEN!,
		smithId: process.env.IC_SMITH_ID!,
		baseURL: process.env.IC_BASE_URL && `${process.env.IC_BASE_URL}/v1`,
	});
	const result = streamText({
		model: ingram(""),
		messages: await convertToModelMessages(body.data.messages as UIMessage[]),
	});
	return result.toUIMessageStreamResponse();
}
