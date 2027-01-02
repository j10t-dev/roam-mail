// Gmail as a `Mailbox`, through Google's own Gmail MCP server: from February 2027 Google asks agents to use that
// instead of the Gmail API.

import {
	type McpAuthProvider,
	McpAuthRequiredError,
	McpClient,
	McpConnectionClosedError,
	McpHttpError,
	McpOAuthAuthorizationRequiredError,
	McpTimeoutError,
	OAuthError,
	STATELESS_PROTOCOL_VERSION,
	StreamableHttpTransport,
} from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
	type Arrival,
	type Email,
	type EmailSummary,
	type Inbox,
	Mailbox,
	type MailProblem,
	MailRefused,
	MailUnavailable,
	SignInEnded,
} from "./mailbox.ts";

/**
 * Google's Gmail MCP server, at the address for clients that show no approval questions. Google offers no tool that
 * sends mail there.
 */
export const GMAIL_SERVER = "https://gmailmcp.googleapis.com/mcp/v1self";

/** What the person allows at sign-in: reading, labels and read marks, new drafts. Not sending, and not deleting. */
export const GMAIL_SCOPES = [
	"https://www.googleapis.com/auth/gmail.readonly",
	"https://www.googleapis.com/auth/gmail.messages.modify",
	"https://www.googleapis.com/auth/gmail.drafts.create",
] as const;

/** What sends a sign-in to Google. */
export type GmailAuth = {
	readonly provider: McpAuthProvider;
	/** Whether Google ended the sign-in or it lacks a permission. False when it only couldn't be renewed just now. */
	readonly isOver: () => boolean;
};

/** The mailbox whose sign-in `auth` sends. It connects when it is first used and disconnects with its layer. */
export const layerGmail = (auth: GmailAuth): Layer.Layer<Mailbox, MailProblem> =>
	Layer.effect(
		Mailbox,
		Effect.gen(function* () {
			const client = yield* connected(auth);

			/** Calls a tool. Only what may safely happen twice is asked again after a failure. */
			const call = <A>(tool: GmailTool<A>, args: Record<string, unknown>): Effect.Effect<A, MailProblem> => {
				const once = Effect.tryPromise({
					try: async (signal) => client.callTool(tool.name, args, { signal }),
					catch: (error) => problemOf(error, auth),
				}).pipe(Effect.flatMap((result) => answerOf(tool, result)));
				return tool.repeatable ? once.pipe(Effect.retry(WHILE_UNAVAILABLE)) : once;
			};

			const labels = call(LIST_LABELS, {}).pipe(
				Effect.map(
					({ labels = [] }): ReadonlyMap<string, string> =>
						new Map(
							labels.flatMap(({ labelId, name, labelType }) => (labelType === "USER" ? [[labelId, name]] : [])),
						),
				),
			);

			/** Every email of a conversation a search found: the search shows five at most. */
			const messagesOf = (
				{ id, messageCount = 0, messages = [] }: typeof Thread.Type,
				messageFormat: "MINIMAL" | "METADATA_ONLY",
			): Effect.Effect<readonly (typeof Message.Type)[], MailProblem> =>
				messageCount > messages.length
					? call(GET_THREAD, { threadId: id, messageFormat }).pipe(Effect.map(({ messages: all = [] }) => all))
					: Effect.succeed(messages);

			/** Gmail's id of the label called `name`. */
			const labelId = (name: string): Effect.Effect<string, MailProblem> =>
				labels.pipe(
					Effect.flatMap((names) => {
						const found = [...names].find(([, each]) => each === name)?.[0];
						return found === undefined
							? Effect.fail(new MailRefused({ reason: `Gmail has no label called "${name}".` }))
							: Effect.succeed(found);
					}),
				);

			return Mailbox.of({
				inbox: Effect.fn("Gmail.inbox")(function* (since: number): Effect.fn.Return<Inbox, MailProblem> {
					const arrivals: Arrival[] = [];
					let heldBack = 0;
					let pageToken: string | undefined;
					do {
						const page = yield* call(SEARCH_THREADS, {
							query: `in:inbox newer_than:${daysSince(since)}d`,
							view: "THREAD_VIEW_METADATA_ONLY",
							pageSize: PAGE_MAX,
							...(pageToken === undefined ? {} : { pageToken }),
						});
						for (const thread of page.threads ?? []) {
							for (const message of yield* messagesOf(thread, "METADATA_ONLY"))
								if (message.labelIds?.includes("INBOX") === true && receivedAt(message) >= since)
									arrivals.push({ id: message.id, receivedAt: receivedAt(message) });
						}
						heldBack += heldBackIn(page);
						pageToken = page.nextPageToken === "" ? undefined : page.nextPageToken;
					} while (pageToken !== undefined);
					return { arrivals: arrivals.toSorted((a, b) => a.receivedAt - b.receivedAt), heldBack };
				}),

				search: Effect.fn("Gmail.search")(function* ({ query, page }) {
					const [names, found] = yield* Effect.all(
						[labels, call(SEARCH_THREADS, { query, ...(page === null ? {} : { pageToken: page }) })],
						{ concurrency: 2 },
					);
					const conversations = yield* Effect.forEach(
						found.threads ?? [],
						(thread) => messagesOf(thread, "MINIMAL"),
						{ concurrency: 4 },
					);
					return {
						emails: conversations.flat().map((message): EmailSummary => summaryOf(message, names)),
						next: found.nextPageToken === undefined || found.nextPageToken === "" ? null : found.nextPageToken,
						heldBack: heldBackIn(found),
					};
				}),

				read: Effect.fn("Gmail.read")(function* (id: string): Effect.fn.Return<Email, MailProblem> {
					const [names, message] = yield* Effect.all([labels, call(GET_MESSAGE, { messageId: id })], {
						concurrency: 2,
					});
					return {
						...summaryOf(message, names),
						to: [...(message.toRecipients ?? [])],
						cc: [...(message.ccRecipients ?? [])],
						text: message.plaintextBody ?? "",
						attachments: (message.attachments ?? []).map(({ filename = "unnamed" }): string => filename),
					};
				}),

				labels: labels.pipe(Effect.map((names): readonly string[] => [...names.values()])),

				change: Effect.fn("Gmail.change")(function* ({ id, addLabel, markRead }) {
					const added = addLabel === null ? null : yield* labelId(addLabel);
					yield* call(UPDATE_LABELS, {
						messageId: id,
						...(added === null ? {} : { addLabelIds: [added] }),
						...(markRead ? { removeLabelIds: ["UNREAD"] } : {}),
					});
				}),

				move: Effect.fn("Gmail.move")(function* ({ id, from, to }) {
					const [taken, added] = yield* Effect.all([labelId(from), labelId(to)]);
					yield* call(UPDATE_LABELS, { messageId: id, addLabelIds: [added], removeLabelIds: [taken] });
				}),

				draft: Effect.fn("Gmail.draft")(function* ({ to, cc, subject, body, answers }) {
					const draft = yield* call(CREATE_DRAFT, {
						to,
						...(cc.length === 0 ? {} : { cc }),
						subject,
						body,
						...(answers === null ? {} : { replyToMessageId: answers }),
					});
					return { link: draft.viewUrl ?? "https://mail.google.com/mail/#drafts" };
				}),
			});
		}),
	);

/** The most conversations Google lists at once. */
const PAGE_MAX = 50;

/** Google takes no time of day in a search, only whole days back. */
const daysSince = (time: number): number => Math.max(1, Math.ceil((Date.now() - time) / 86_400_000));

const WHILE_UNAVAILABLE = Schedule.exponential("500 millis").pipe(
	Schedule.upTo({ times: 3 }),
	Schedule.setInputType<MailProblem>(),
	Schedule.while(({ input }): boolean => input._tag === "MailUnavailable"),
);

const connected = (auth: GmailAuth) =>
	Effect.acquireRelease(
		Effect.tryPromise({
			try: async () => {
				const client = new McpClient({ name: "pi", version: "1", protocol: STATELESS_PROTOCOL_VERSION });
				await client.connect(
					new StreamableHttpTransport({ url: GMAIL_SERVER, authProvider: auth.provider, openGetStream: false }),
				);
				return client;
			},
			catch: (error) => problemOf(error, auth),
		}).pipe(Effect.retry(WHILE_UNAVAILABLE)),
		(client) =>
			Effect.promise(async () => {
				// A sign-in renewed just now is saved before the connection goes.
				await auth.provider.settled();
				await client.close();
			}),
	);

function problemOf(error: unknown, auth: GmailAuth): MailProblem {
	if (
		error instanceof McpOAuthAuthorizationRequiredError ||
		error instanceof McpAuthRequiredError ||
		error instanceof OAuthError
	)
		return auth.isOver()
			? new SignInEnded({ reason: "Google asks for a new sign-in." })
			: new MailUnavailable({ reason: "Google couldn't renew the sign-in just now." });
	const reason = error instanceof Error ? error.message : String(error);
	if (error instanceof McpHttpError)
		return error.status === 429 || error.status >= 500
			? new MailUnavailable({ reason: `Google answered ${error.status}.` })
			: new MailRefused({ reason });
	if (error instanceof McpTimeoutError || error instanceof McpConnectionClosedError || error instanceof TypeError)
		return new MailUnavailable({ reason: `Google can't be reached (${reason}).` });
	return new MailRefused({ reason });
}

/** A tool's answer in the plugin's types. */
function answerOf<A>(
	tool: GmailTool<A>,
	result: Awaited<ReturnType<McpClient["callTool"]>>,
): Effect.Effect<A, MailRefused> {
	const words = result.content.flatMap((part): string[] => (part.type === "text" ? [part.text] : [])).join("\n");
	if (result.isError === true) return Effect.fail(new MailRefused({ reason: `Google refused: ${words}` }));
	return Effect.try({
		try: (): unknown => result.structuredContent ?? JSON.parse(words),
		catch: () => undefined,
	}).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(tool.answer)),
		Effect.mapError(
			() => new MailRefused({ reason: `Google's answer to ${tool.name} has a form this plugin doesn't know.` }),
		),
	);
}

const summaryOf = (message: typeof Message.Type, names: ReadonlyMap<string, string>): EmailSummary => {
	const { id, threadId = id, sender = "", labelIds = [] } = message;
	const name = message.addressDisplayNames?.find(({ emailAddress }) => emailAddress === sender)?.displayName;
	return {
		id,
		conversation: threadId,
		from: name === undefined || name === "" ? sender : `${name} <${sender}>`,
		subject: message.subject ?? "",
		preview: message.snippet ?? "",
		receivedAt: receivedAt(message),
		labels: labelIds.flatMap((labelId) => names.get(labelId) ?? []),
		unread: labelIds.includes("UNREAD"),
		inInbox: labelIds.includes("INBOX"),
		link: message.viewUrl ?? `https://mail.google.com/mail/#all/${threadId}`,
	};
};

const heldBackIn = ({ omittedContent }: typeof SearchAnswer.Type): number =>
	(omittedContent?.omittedReasonCounts ?? []).reduce((sum, { omittedCount = 0 }) => sum + omittedCount, 0);

const receivedAt = ({ internalDate, date }: typeof Message.Type): number =>
	internalDate === undefined ? Date.parse(date ?? "") : Number(internalDate);

// Google leaves out every field that is empty.
const text = Schema.optionalKey(Schema.String);
const texts = Schema.optionalKey(Schema.Array(Schema.String));

const Message = Schema.Struct({
	id: Schema.String,
	threadId: text,
	sender: text,
	addressDisplayNames: Schema.optionalKey(Schema.Array(Schema.Struct({ emailAddress: text, displayName: text }))),
	toRecipients: texts,
	ccRecipients: texts,
	subject: text,
	snippet: text,
	plaintextBody: text,
	attachments: Schema.optionalKey(Schema.Array(Schema.Struct({ filename: text }))),
	labelIds: texts,
	internalDate: text,
	date: text,
	viewUrl: text,
});

const Thread = Schema.Struct({
	id: Schema.String,
	messageCount: Schema.optionalKey(Schema.Number),
	messages: Schema.optionalKey(Schema.Array(Message)),
});

const SearchAnswer = Schema.Struct({
	threads: Schema.optionalKey(Schema.Array(Thread)),
	nextPageToken: text,
	omittedContent: Schema.optionalKey(
		Schema.Struct({
			omittedReasonCounts: Schema.optionalKey(
				Schema.Array(Schema.Struct({ omittedCount: Schema.optionalKey(Schema.Number) })),
			),
		}),
	),
});

type GmailTool<A> = {
	readonly name: string;
	readonly answer: Schema.Codec<A, unknown>;
	/** Whether a second call after a failed one does no harm. */
	readonly repeatable: boolean;
};

const gmailTool = <A, I>(name: string, answer: Schema.Codec<A, I>, repeatable = true): GmailTool<A> => ({
	name,
	answer,
	repeatable,
});

const LIST_LABELS = gmailTool(
	"list_labels",
	Schema.Struct({
		labels: Schema.optionalKey(
			Schema.Array(Schema.Struct({ labelId: Schema.String, name: Schema.String, labelType: text })),
		),
	}),
);
const SEARCH_THREADS = gmailTool("search_threads", SearchAnswer);
const GET_THREAD = gmailTool("get_thread", Thread);
const GET_MESSAGE = gmailTool("get_message", Message);
const UPDATE_LABELS = gmailTool("update_message_labels", Schema.Struct({}));
const CREATE_DRAFT = gmailTool("create_draft", Schema.Struct({ viewUrl: text }), false);
