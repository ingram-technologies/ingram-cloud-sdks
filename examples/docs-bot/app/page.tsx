import { DocsChat } from "../components/docs-chat";

export default function Page() {
	return (
		<main style={{ maxWidth: 720, margin: "0 auto", padding: "32px 16px" }}>
			<h1 style={{ fontSize: 24, margin: 0 }}>Ask the Ingram Cloud docs</h1>
			<p style={{ opacity: 0.7 }}>
				Answers come only from the public documentation, with the page cited.
			</p>
			<DocsChat api="/api/chat" />
		</main>
	);
}
