/**
 * One rendering for every failure, and an exit code a script can branch on.
 *
 * `1` is the API refusing, `2` is the caller misusing the tool, `3` is "you
 * are not signed in" — separated because the third is the only one a wrapper
 * script can fix by itself.
 */

import { consoleBase } from "./config.js";

interface ApiFailure {
	status?: number;
	code?: string;
	requestId?: string;
	detail?: string;
	message: string;
}

/** Whatever was thrown, as the `ApiFailure` shape a real `ICError` (or a
 *  config error like "Not signed in…") carries. `throw` accepts any value —
 *  a rejected promise's reason is often a bare string — so this is not a
 *  no-op cast: anything without a `message` string gets one via `String()`. */
function asFailure(error: unknown): ApiFailure {
	if (error instanceof Error) return error as Error & ApiFailure;
	return { message: String(error) };
}

/** The console's Billing page, where a card is added and credit is bought. */
function billingPage(consoleUrl: string): string {
	return new URL("/console/settings/billing", consoleUrl).href;
}

/** The instruction that starts a card setup returning to `consoleUrl`. */
export function cardSetupInstruction(consoleUrl: string): string {
	return [
		"This organization needs a card before it can run agents. There's no charge, and it unlocks €10 in credit. Run:",
		`  ic organization billing setup --return-url '${billingPage(consoleUrl)}?setup={CHECKOUT_SESSION_ID}'`,
		"then open the url it prints.",
	].join("\n");
}

export function messageFor(error: unknown): string {
	const e = asFailure(error);
	// The API's message serves every caller; the CLI can name what fixes these two.
	if (e.code === "card_required") return cardSetupInstruction(consoleBase());
	if (e.code === "insufficient_credits") {
		return `This organization is out of credits.\n  ${billingPage(consoleBase())}`;
	}
	const head = e.detail ?? e.message;
	const parts = [head];
	if (e.code) parts.push(`(${e.code})`);
	if (e.requestId) parts.push(`request ${e.requestId}`);
	return parts.join(" ");
}

export function exitCodeFor(error: unknown): number {
	const e = asFailure(error);
	if (/Not signed in|No project selected/.test(e.message ?? "")) return 3;
	if (e.status) return 1;
	return 2;
}

/** Print a failure to stderr and return the process exit code. */
export function reportError(error: unknown): number {
	process.stderr.write(`error: ${messageFor(error)}\n`);
	return exitCodeFor(error);
}
