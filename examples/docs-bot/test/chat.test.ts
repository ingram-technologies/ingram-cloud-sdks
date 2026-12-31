import { describe, expect, it } from "vitest";
import {
	MAX_BODY,
	MAX_KEYS,
	MAX_QUESTION,
	prepare,
	rateLimited,
	readJson,
} from "../lib/chat";

const msg = (role: "user" | "assistant", text: string, n = 1) => ({
	id: `${role}-${text.length}-${n}`,
	role,
	parts: [{ type: "text", text }],
});

describe("prepare", () => {
	it("refuses a too-long newest question with a readable reason", () => {
		const out = prepare({ messages: [msg("user", "x".repeat(MAX_QUESTION + 1))] });
		expect(out).toMatchObject({ error: expect.stringContaining("too long") });
	});

	it("trims old history instead of refusing it", () => {
		const out = prepare({
			messages: [
				msg("user", "x".repeat(MAX_QUESTION * 3), 1),
				msg("assistant", "a".repeat(50_000), 2),
				msg("user", "how do I create a smith?", 3),
			],
		});
		if ("error" in out) throw new Error(out.error);
		expect(out.messages.length).toBeGreaterThan(0);
		const chars = out.messages
			.flatMap((m) => m.parts)
			.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0);
		expect(chars).toBeLessThanOrEqual(12_000);
		expect(out.messages.at(-1)?.role).toBe("user");
	});

	it("keeps only the newest messages of a long history", () => {
		const messages = Array.from({ length: 200 }, (_, i) =>
			msg(i % 2 ? "assistant" : "user", `m${i}`, i),
		).concat(msg("user", "last", 999));
		const out = prepare({ messages });
		if ("error" in out) throw new Error(out.error);
		expect(out.messages.length).toBeLessThanOrEqual(10);
	});
});

describe("readJson", () => {
	it("stops reading an oversized body without a content-length", async () => {
		const chunk = new TextEncoder().encode("x".repeat(MAX_BODY));
		let pulls = 0;
		const body = new ReadableStream({
			pull(c) {
				pulls++;
				c.enqueue(chunk);
			},
		});
		const req = new Request("http://x/", {
			method: "POST",
			body,
			duplex: "half",
		} as RequestInit);
		await expect(readJson(req)).rejects.toThrow();
		expect(pulls).toBeLessThan(5);
	});
});

describe("rateLimited", () => {
	it("limits one key, then caps the map and sweeps stale keys", () => {
		const t = 1_000_000;
		for (let i = 0; i < 10; i++) expect(rateLimited("one", t)).toBe(false);
		expect(rateLimited("one", t)).toBe(true);
		for (let i = 0; i < MAX_KEYS; i++) rateLimited(`ip-${i}`, t);
		expect(rateLimited("new", t)).toBe(true);
		expect(rateLimited("new", t + 60_000)).toBe(false);
	});

	it("does not count refused requests, so a visitor who keeps trying gets back in", () => {
		const t = 2_000_000;
		for (let i = 0; i < 10; i++) rateLimited("eager", t);
		for (let i = 0; i < 100; i++)
			expect(rateLimited("eager", t + 30_000)).toBe(true);
		expect(rateLimited("eager", t + 60_000)).toBe(false);
	});
});
