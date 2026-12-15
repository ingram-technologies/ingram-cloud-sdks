import type { ReactNode } from "react";

export const metadata = { title: "Ingram Cloud docs bot" };

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<body
				style={{
					margin: 0,
					background: "#fafaf9",
					color: "#1c1917",
					font: "16px/1.55 system-ui, sans-serif",
				}}
			>
				{children}
			</body>
		</html>
	);
}
