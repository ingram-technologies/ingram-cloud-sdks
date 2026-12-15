"use client";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useState } from "react";

// The route answers a refused request with {"error": "<reason for the visitor>"}.
function reason(message: string): string | undefined {
	try {
		const { error } = JSON.parse(message);
		return typeof error === "string" ? error : undefined;
	} catch {
		return undefined;
	}
}

// Self-contained: sizes to its container and inherits text color and font, so it
// is an inline block, a search box that grows into a conversation below it; it sits in any page, light or dark. `api` is the route that streams the reply.
export function DocsChat({ api = "/api/chat" }: { api?: string }) {
	const { messages, sendMessage, status, error } = useChat({
		transport: new DefaultChatTransport({ api }),
	});
	const [input, setInput] = useState("");
	const busy = status === "submitted" || status === "streaming";
	const line = "1px solid rgba(128,128,128,.35)";

	return (
		<div style={{ width: "100%", font: "inherit", color: "inherit" }}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!input.trim() || busy) return;
					sendMessage({ text: input });
					setInput("");
				}}
				style={{ display: "flex", gap: 8, marginBottom: 12 }}
			>
				<input
					value={input}
					maxLength={2000}
					onChange={(e) => setInput(e.target.value)}
					placeholder="How do I create a smith?"
					style={{
						flex: 1,
						minWidth: 0,
						padding: "8px 12px",
						borderRadius: 8,
						border: line,
						background: "transparent",
						color: "inherit",
						font: "inherit",
					}}
				/>
				<button
					disabled={busy}
					style={{
						padding: "8px 16px",
						borderRadius: 8,
						border: line,
						background: "rgba(128,128,128,.25)",
						color: "inherit",
						font: "inherit",
					}}
				>
					{busy ? "…" : "Ask"}
				</button>
			</form>
			{messages.map((m) => (
				<div
					key={m.id}
					style={{
						margin: "12px 0",
						padding: "10px 14px",
						borderRadius: 12,
						whiteSpace: "pre-wrap",
						border: line,
						background:
							m.role === "user" ? "rgba(128,128,128,.15)" : "transparent",
					}}
				>
					{m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")}
				</div>
			))}
			{error && (
				<p role="alert" style={{ color: "#ef4444" }}>
					{reason(error.message) ??
						"The assistant could not answer just now. Ask again in a moment."}
				</p>
			)}
		</div>
	);
}
