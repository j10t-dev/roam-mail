// Google in place of `fetch`, with made-up mail: its sign-in and its Gmail MCP server as far as the plugin uses them.
// Any other address but this computer's own fails, so no test reaches the network.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { GMAIL_SERVER } from "../gmail.ts";

type StoredEmail = {
	readonly id: string;
	readonly threadId: string;
	readonly from: string;
	readonly name: string;
	readonly subject: string;
	readonly text: string;
	readonly receivedAt: number;
	labelIds: string[];
};
type Arguments = Record<string, unknown>;

export const CLIENT = { id: "made-up.apps.googleusercontent.com", secret: "made-up-secret" };

/** The file Google gives for a client. */
export const CLIENT_FILE = JSON.stringify({ installed: { client_id: CLIENT.id, client_secret: CLIENT.secret } });

export const LABELS = ["Needs me", "Waiting", "People", "Keep", "Jobs", "Noise"];

export class GmailStandIn {
	readonly emails: StoredEmail[] = [];
	readonly drafts: Arguments[] = [];
	/** The tools called, in order. */
	readonly calls: string[] = [];
	/** The labels the person made, by id. */
	readonly labels = new Map(LABELS.map((name, at) => [`Label_${at + 1}`, name]));
	/** How many of the next calls, of one tool or of any, fail with this HTTP status. */
	failing: { times: number; readonly status: number; readonly tool?: string } = { times: 0, status: 503 };
	/** Google can't renew a sign-in just now. */
	renewalFails = false;
	/** How many emails each search says it held back. */
	heldBack = 0;
	/** Ignores changes while still saying they were made. */
	forgetful = false;
	/** What the person allowed; undefined: all that was asked. */
	granted: string | undefined;
	/** Google no longer knows the sign-in. */
	signInEnded = false;
	readonly #accessTokens = new Set<string>();
	#challenge = "";
	#asked = "";
	#count = 0;
	readonly #realFetch = globalThis.fetch;

	install(): void {
		globalThis.fetch = async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : input);
			if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return this.#realFetch(input, init);
			if (url.href === GMAIL_SERVER) {
				// As far away as a real one, so that calls made at once do overlap.
				await setTimeout(5);
				return this.#server(init);
			}
			if (url.href === "https://oauth2.googleapis.com/token")
				return this.#token(new URLSearchParams(String(init?.body)), new Headers(init?.headers));
			if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
				return Response.json({ resource: GMAIL_SERVER, authorization_servers: ["https://accounts.google.com/"] });
			if (url.hostname === "accounts.google.com" && url.pathname.startsWith("/.well-known/"))
				return Response.json({
					issuer: "https://accounts.google.com",
					authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
					token_endpoint: "https://oauth2.googleapis.com/token",
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
					authorization_response_iss_parameter_supported: true,
					token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
				});
			throw new Error(`No test may reach ${url.href}`);
		};
	}

	uninstall(): void {
		globalThis.fetch = this.#realFetch;
	}

	/** An email arrives in the inbox, unread. */
	arrives(email: Partial<StoredEmail> & { readonly id: string }): StoredEmail {
		const stored = {
			threadId: email.id,
			from: "ada@example.com",
			name: "Ada",
			subject: `Subject of ${email.id}`,
			text: `Text of ${email.id}`,
			receivedAt: Date.now(),
			labelIds: ["INBOX", "UNREAD"],
			...email,
		};
		this.emails.push(stored);
		return stored;
	}

	/** The person allows what the address asks: where Google then sends their browser. */
	allows(authorizationUrl: string): string {
		const url = new URL(authorizationUrl);
		this.#challenge = url.searchParams.get("code_challenge") ?? "";
		this.#asked = url.searchParams.get("scope") ?? "";
		const back = new URL(url.searchParams.get("redirect_uri") ?? "");
		back.searchParams.set("state", url.searchParams.get("state") ?? "");
		back.searchParams.set("code", "made-up-code");
		back.searchParams.set("iss", "https://accounts.google.com");
		return back.href;
	}

	/** A token that works, as an earlier sign-in left it. */
	accessToken(): string {
		const token = `access-${++this.#count}`;
		this.#accessTokens.add(token);
		return token;
	}

	/** Every access token runs out, as after an hour. */
	tokensRunOut(): void {
		this.#accessTokens.clear();
	}

	#token(form: URLSearchParams, headers: Headers): Response {
		const basic = `Basic ${btoa(`${CLIENT.id}:${CLIENT.secret}`)}`;
		if (headers.get("authorization") !== basic && form.get("client_secret") !== CLIENT.secret)
			return Response.json({ error: "invalid_client" }, { status: 401 });
		if (this.renewalFails) return new Response("no", { status: 503 });
		if (form.get("grant_type") === "refresh_token")
			return this.signInEnded
				? Response.json({ error: "invalid_grant" }, { status: 400 })
				: Response.json({ access_token: this.accessToken(), token_type: "Bearer", expires_in: 3600 });
		const verifier = form.get("code_verifier") ?? "";
		assert.equal(createHash("sha256").update(verifier).digest("base64url"), this.#challenge);
		return Response.json({
			access_token: this.accessToken(),
			refresh_token: "refresh",
			token_type: "Bearer",
			expires_in: 3600,
			scope: this.granted ?? this.#asked,
		});
	}

	#server(init: RequestInit | undefined): Response {
		const { id, method, params } = JSON.parse(String(init?.body)) as {
			readonly id: number;
			readonly method: string;
			readonly params: { readonly name: string; readonly arguments: Arguments };
		};
		const answer = (result: object): Response =>
			Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
		if (method === "server/discover")
			return answer({
				supportedVersions: ["2026-07-28"],
				capabilities: { tools: {} },
				serverInfo: { name: "gmailmcp", version: "stand-in" },
			});
		const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
		if (this.signInEnded || !this.#accessTokens.has(token)) return new Response("no", { status: 401 });
		this.calls.push(params.name);
		if (this.failing.times > 0 && (this.failing.tool ?? params.name) === params.name) {
			this.failing.times--;
			return new Response("no", { status: this.failing.status });
		}
		const result = this.#call(params.name, params.arguments);
		return typeof result === "string"
			? answer({ content: [{ type: "text", text: result }], isError: true })
			: answer({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
	}

	/** A tool's answer, or Google's words when it refuses. */
	#call(tool: string, args: Arguments): object | string {
		const email = this.emails.find(({ id }) => id === args.messageId);
		switch (tool) {
			case "list_labels":
				return {
					labels: [
						{ labelId: "INBOX", name: "INBOX", labelType: "SYSTEM" },
						...[...this.labels].map(([labelId, name]) => ({ labelId, name, labelType: "USER" })),
					],
				};
			case "search_threads":
				return this.#search(args);
			case "get_thread":
				return threadOf(String(args.threadId), this.emails, Number.POSITIVE_INFINITY);
			case "get_message":
				return email === undefined ? "Message not found." : { ...messageOf(email), plaintextBody: email.text };
			case "update_message_labels": {
				if (email === undefined) return "Message not found.";
				const { addLabelIds = [], removeLabelIds = [] } = args as Record<string, string[]>;
				if (!this.forgetful)
					email.labelIds = [
						...new Set([...email.labelIds.filter((label) => !removeLabelIds.includes(label)), ...addLabelIds]),
					];
				return { messageId: email.id, labelIds: email.labelIds };
			}
			case "create_draft":
				this.drafts.push(args);
				return { id: "draft-1", viewUrl: "https://mail.google.com/mail/#drafts/draft-1" };
			default:
				throw new Error(`The plugin has no business with ${tool}`);
		}
	}

	/** Every conversation with an email in the inbox, two to a page, each with its first five emails. */
	#search({ pageToken = "0" }: { readonly pageToken?: string }): object {
		const inbox = this.emails.filter(({ labelIds }) => labelIds.includes("INBOX"));
		const threads = [...new Set(inbox.map(({ threadId }) => threadId))];
		const from = Number(pageToken);
		return {
			...(threads.length === 0
				? {}
				: { threads: threads.slice(from, from + 2).map((id) => threadOf(id, this.emails, 5)) }),
			...(threads.length > from + 2 ? { nextPageToken: String(from + 2) } : {}),
			...(this.heldBack === 0
				? {}
				: {
						omittedContent: {
							omittedReasonCounts: [{ reason: "SUSPICIOUS_CONTENT", omittedCount: this.heldBack }],
						},
					}),
		};
	}
}

const threadOf = (id: string, emails: readonly StoredEmail[], most: number): object => {
	const messages = emails.filter(({ threadId }) => threadId === id);
	return { id, messageCount: messages.length, messages: messages.slice(0, most).map(messageOf) };
};

const messageOf = ({ id, threadId, from, name, subject, text, receivedAt, labelIds }: StoredEmail): object => ({
	id,
	threadId,
	sender: from,
	addressDisplayNames: [{ emailAddress: from, displayName: name }],
	toRecipients: ["me@example.com"],
	subject,
	snippet: text.slice(0, 20),
	labelIds,
	internalDate: String(receivedAt),
	viewUrl: `https://mail.google.com/mail/#all/${id}`,
});
