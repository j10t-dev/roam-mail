// The mail accounts on the server: what each may do, its sign-in, and the timer that looks for new mail. Mail itself is
// never stored: of an email the chat was told of, its id and arrival stay until no check looks back that far.

import {
	and,
	bool,
	type Ctx,
	callerKeyOf,
	epochOf,
	eq,
	type FacetHost,
	int,
	invalid,
	json,
	lt,
	type PiRoamPrincipal,
	PluginError,
	query,
	reportError,
	type SessionId,
	sleep,
	str,
	untilAborted,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { saveSignInCredential } from "@earendil-works/pi-roam/v1/server/auth";
import { Secrets, valueUnavailable } from "@earendil-works/pi-roam/v1/server/secrets";
import { SAID_MAX, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { MailAccounts } from "./accounts.server.ts";
import {
	ACCOUNT_FLOW,
	type AccountFacts,
	AccountId,
	type AccountView,
	GMAIL,
	LabelNames,
	StoredWatch,
} from "./contract.ts";
import { type EmailSummary, Mailbox, type MailProblem, MailUnavailable, SignInEnded } from "./mailbox.ts";
import { messages } from "./messages.ts";
import { mailPlugin } from "./plugin.ts";
import { keptMailbox, keptSignIn, type MailSignIn, type OpenMailbox } from "./sign-ins.ts";
import { moveEmail, type Sorted, sortEmail } from "./sort-email.ts";
import { afterInbox, afterProblem, handedOver, lookFrom, minuteMs, startedAt, type Watch, wakeText } from "./watch.ts";

const Accounts = mailPlugin.table("accounts", {
	version: 1,
	columns: {
		account: AccountId,
		labels: json(LabelNames, { version: 1 }),
		mayChange: bool(),
		/** What the vault calls its sign-in; "": none. */
		signIn: str(),
		/** The chat told of new email; "": none. */
		session: str(),
		watch: json(StoredWatch, { version: 1 }),
		/** Why the chat couldn't be told; "": it could. */
		undelivered: str(),
	},
	key: ["account"],
});
type Account = {
	readonly account: AccountId;
	readonly labels: AccountView["labels"];
	readonly mayChange: boolean;
	readonly signIn: string;
	readonly session: string;
	readonly watch: Watch | null;
	readonly undelivered: string;
};

/** The mail service each account signed in to. A table of its own: the first version's stays as it was. */
const Services = mailPlugin.table("services", {
	version: 1,
	columns: { account: AccountId, service: str() },
	key: ["account"],
});

/** The move between two labels a person allowed, if any. A table of its own, as the services' is. */
const Moves = mailPlugin.table("moves", {
	version: 1,
	columns: { account: AccountId, fromLabel: str(), toLabel: str() },
	key: ["account"],
});

/** The emails a chat was told of: none is told twice. */
const ToldEmails = mailPlugin.table("told-emails", {
	version: 1,
	columns: { account: AccountId, email: str(), receivedAt: int() },
	key: ["account", "email"],
});

/** The most of an email's text an agent gets. */
const TEXT_MAX = 50_000;

/** Serves `MailAccounts` on `host`. */
export function serveAccounts(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		MailAccounts,
		(_params, self) => {
			const accounts = self.table(Accounts);
			const toldEmails = self.table(ToldEmails);
			const services = self.table(Services);
			const moves = self.table(Moves);
			const secrets = self.get(Secrets, {});
			const runtime = self.registry(ServerRuntime);
			/** The mailbox of each sign-in, by what the vault calls it: one for all its users, so they renew it in turn. */
			const mailboxes = new Map<string, Promise<OpenMailbox>>();
			/** One sort or move of an account at a time, and one check. */
			const sortInTurn = turns();
			const checkInTurn = turns();
			/** The accounts whose next check was asked for and hasn't begun. */
			const askedFor = new Set<AccountId>();
			/** What listens for new email now, by what the vault calls its sign-in. */
			const listening = new Map<string, AbortController>();
			/** The context for work no call carries, once this store is live. */
			const live = new Promise<Ctx<PiRoamPrincipal>>((resolve) =>
				self.onLive(async (ctx) => {
					resolve(ctx);
					await untilAborted(ctx);
				}),
			);

			const read = (account: AccountId, ctx: Ctx<PiRoamPrincipal>): Promise<Account | undefined> =>
				self.tx((tx) => tx.get(accounts, { account }), ctx);
			/** Keeps only the sign-in `token` of an account, "" for none: in the vault and in use. */
			const keepOnly = async (account: AccountId, token: string, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
				const before = (await read(account, ctx))?.signIn ?? "";
				await update(account, { signIn: token }, ctx);
				mailboxes.delete(before);
				await secrets.keepOnly({ thing: account, tokens: token === "" ? [] : [token] }, ctx);
			};
			const update = (account: AccountId, set: Partial<Account>, ctx: Ctx<PiRoamPrincipal>): Promise<void> =>
				self.tx((tx) => tx.update(accounts, { account }, set), ctx);

			/** Runs `work` on the account's mailbox. Fails only with a problem of the mail service or its sign-in. */
			const attempt = async <A>(
				{ account, signIn }: Account,
				work: Effect.Effect<A, MailProblem, Mailbox>,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<Result.Result<A, MailProblem>> => {
				let mailbox: OpenMailbox;
				try {
					mailbox = await opened(account, signIn);
				} catch (error) {
					return Result.fail(vaultProblem(error));
				}
				return Effect.runPromise(work.pipe(Effect.provide(mailbox.layer), Effect.result), {
					signal: ctx.abortSignal,
				});
			};

			/** What an account's sign-in opens, opened once. Rejects when the vault can't give it. */
			const opened = async (account: AccountId, signIn: string): Promise<OpenMailbox> => {
				const opening =
					mailboxes.get(signIn) ?? keptMailbox(secrets, { thing: account, token: signIn }, await live);
				mailboxes.set(signIn, opening);
				try {
					return await opening;
				} catch (error) {
					mailboxes.delete(signIn);
					throw error;
				}
			};

			/** As `attempt`, for a caller: a problem is an error in words they can act on, `unanswered` if no answer came. */
			const inMailbox = async <A>(
				id: AccountId,
				work: (account: Account) => Effect.Effect<A, MailProblem, Mailbox>,
				ctx: Ctx<PiRoamPrincipal>,
				unanswered = "Try again later.",
			): Promise<A> => {
				const account = await read(id, ctx);
				if (account === undefined || account.signIn === "")
					throw failure("not-connected", "No mailbox is connected. A person signs in at the account's settings.");
				const result = await attempt(account, work(account), ctx);
				if (Result.isSuccess(result)) return result.success;
				const { _tag, reason } = result.failure;
				switch (_tag) {
					case "SignInEnded":
						throw failure("signed-out", `${reason} A person signs in again at the account's settings.`);
					case "MailUnavailable":
						throw failure("unavailable", `${reason} ${unanswered}`);
					case "MailRefused":
						throw failure("refused", reason);
				}
			};

			/** Whether the chat's agents may use the account: one of them may have moved since the watch began. */
			const mayBeTold = async ({ account, session }: Account, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> => {
				// Casts: written from a chat's own id, and a chat is a place by the same id.
				const agents = callerKeyOf({ kind: "agent", session: session as SessionId });
				const place = { workspace: session as string as WorkspaceId, thing: account, callerKey: agents };
				const answer = await (await ctx.get(Things, {})).answerOf(place, ctx);
				return answer?.ticks.includes("use") === true;
			};

			/** Looks for new mail in a watched mailbox that is due, and hands the chat what it is to be told. */
			const check = async (id: AccountId, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
				const account = await read(id, ctx);
				if (account === undefined || account.watch === null || account.signIn === "") return;
				if (!(await mayBeTold(account, ctx)))
					return update(id, { undelivered: "the chat may not use this mailbox" }, ctx);
				if (account.watch.message !== null) return deliver(account, account.watch.message, ctx);
				if (account.watch.nextCheckAt > Date.now()) return;
				const from = lookFrom(account.watch);
				const inbox = await attempt(
					account,
					Mailbox.use((mailbox) => mailbox.inbox(from)),
					ctx,
				);
				const now = Date.now();
				const messageId = uuidv7();
				const after = await self.tx(async (tx) => {
					const current: Account | undefined = await tx.get(accounts, { account: id });
					// The watch ended or began anew, or someone signed in again, while the mailbox was read.
					if (current === undefined || current.watch === null || current.watch.since !== account.watch?.since)
						return undefined;
					if (current.signIn !== account.signIn) return undefined;
					let watch: Watch;
					if (Result.isSuccess(inbox)) {
						const known = new Set<string>();
						const ofAccount = query(ToldEmails).where((row) => eq(row.account, id));
						for await (const { email } of tx.rows(toldEmails, ofAccount)) known.add(email);
						for (const { id: email, receivedAt } of inbox.success.arrivals.filter(
							({ id: email }) => !known.has(email),
						))
							tx.put(toldEmails, { account: id, email, receivedAt });
						watch = afterInbox(current.watch, inbox.success, { known, now, messageId });
						// A mail service may count arrivals in whole seconds, and so look up to one further back.
						tx.deleteWhere(toldEmails, (row) => and(eq(row.account, id), lt(row.receivedAt, from - 1000)));
					} else watch = afterProblem(current.watch, inbox.failure, { now, messageId });
					tx.update(accounts, { account: id }, { watch, undelivered: "" });
					return { ...current, watch };
				}, ctx);
				if (after !== undefined && after.watch.message !== null) await deliver(after, after.watch.message, ctx);
			};

			/** Hands the chat its message, behind a run under way. Undelivered, it is tried again at the next tick. */
			const deliver = async (
				{ account, session }: Account,
				{ id, news }: NonNullable<Watch["message"]>,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<void> => {
				const name = (await (await ctx.get(Things, {})).nameOf({ thing: account }, ctx)) ?? "";
				try {
					// Cast: written from a chat's own id.
					const control = await ctx.get(SessionControl, { session: session as SessionId });
					await control.send(
						{
							text: wakeText(news, { id: account, name }).slice(0, SAID_MAX),
							author: { kind: "plugin", plugin: mailPlugin.name, name: `Mail: ${name}` },
							requestId: `mail:${id}`,
							whenBusy: "followUp",
						},
						ctx,
					);
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) throw error;
					return update(account, { undelivered: error instanceof Error ? error.message : String(error) }, ctx);
				}
				await self.tx(async (tx) => {
					const current: Account | undefined = await tx.get(accounts, { account });
					if (current?.watch?.message?.id === id)
						tx.update(accounts, { account }, { watch: { ...current.watch, message: null }, undelivered: "" });
				}, ctx);
			};

			/** What goes wrong unforeseen in a check is reported, and tried again later. */
			const checked = (account: AccountId, ctx: Ctx<PiRoamPrincipal>): Promise<void> =>
				check(account, ctx).catch((error: unknown) => {
					if (ctx.abortSignal?.aborted !== true) reportError(`mail: a check of ${account}`, error, ctx);
				});

			/** Checks an account now instead of when it is due. Many emails at once need only one check after them. */
			const checkNow = async (account: AccountId, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
				if (askedFor.has(account)) return;
				askedFor.add(account);
				await checkInTurn(account, () => {
					askedFor.delete(account);
					return runtime.value.host.root(async (root) => {
						await self.tx(async (tx) => {
							const watch: Watch | null = (await tx.get(accounts, { account }))?.watch ?? null;
							if (watch !== null)
								tx.update(accounts, { account }, { watch: { ...watch, nextCheckAt: Date.now() } });
						}, root);
						await checked(account, root);
					}, ctx);
				});
			};

			/** Listens for new email where a chat waits for it and the service can, and nowhere else. */
			const listenWhereWatched = async (all: readonly Account[], ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
				const watched = new Map(
					all.flatMap(({ account, signIn, watch }) =>
						watch === null || signIn === "" ? [] : [[signIn, account]],
					),
				);
				for (const [signIn, listener] of listening) if (!watched.has(signIn)) listener.abort();
				for (const [signIn, account] of watched) {
					if (listening.has(signIn)) continue;
					// A sign-in the vault can't give is the check's to tell of.
					const mailbox = await opened(account, signIn).catch(() => null);
					if (mailbox === null || mailbox.listen === null) continue;
					const listener = new AbortController();
					listening.set(signIn, listener);
					const tell = (): void => void checkNow(account, ctx).catch(() => {});
					// Lost, it is taken up again at the next tick, and the checks go on meanwhile.
					void Effect.runPromiseExit(mailbox.listen(tell), {
						signal:
							ctx.abortSignal === undefined
								? listener.signal
								: AbortSignal.any([listener.signal, ctx.abortSignal]),
					}).finally(() => listening.delete(signIn));
				}
			};

			self.onLive(async (ctx) => {
				while (ctx.abortSignal?.aborted !== true) {
					await runtime.value.host.root(async (root) => {
						const all = await self.tx(async (tx) => {
							const found: Account[] = [];
							for await (const account of tx.rows(accounts, query(Accounts))) found.push(account);
							return found;
						}, root);
						await listenWhereWatched(all, ctx);
						for (const { account } of all) await checkInTurn(account, () => checked(account, root));
					}, ctx);
					await sleep(minuteMs() / 2, ctx);
				}
			});

			return {
				view: self.queries(
					accounts,
					{ map: viewOf },
					{ one: ({ account }) => query(Accounts).where((row) => eq(row.account, account)) },
				),
				service: self.queries(
					services,
					// Cast: written from a sign-in's own service.
					{ map: ({ service }) => service as AccountView["service"] & string },
					{ one: ({ account }) => query(Services).where((row) => eq(row.account, account)) },
				),
				moveRule: self.queries(
					moves,
					{ map: ruleOf },
					{ one: ({ account }) => query(Moves).where((row) => eq(row.account, account)) },
				),
				make: ({ account }, ctx) =>
					self.tx((tx) => {
						tx.put(accounts, {
							account,
							labels: [],
							mayChange: false,
							signIn: "",
							session: "",
							watch: null,
							undelivered: "",
						});
						return null;
					}, ctx),
				clear: ({ account }, ctx) =>
					self.tx((tx) => {
						tx.delete(accounts, { account });
						tx.delete(services, { account });
						tx.delete(moves, { account });
						tx.deleteWhere(toldEmails, (row) => eq(row.account, account));
						return null;
					}, ctx),
				client: async ({ account }, ctx) => {
					const signIn = (await read(account, ctx))?.signIn ?? "";
					if (signIn === "") return null;
					try {
						const kept = await keptSignIn(secrets, { thing: account, token: signIn }, ctx);
						return kept.service === GMAIL ? kept.client : null;
					} catch (error) {
						if (valueUnavailable(error)) return null;
						throw error;
					}
				},
				keepSignIn: async ({ account, person, attempt: finished }, ctx) => {
					const { token, metadata: service } = await saveSignInCredential(
						{ person, attempt: finished, flow: ACCOUNT_FLOW, thing: account, binding: "thing" },
						// Cast: only this plugin's flow makes it.
						(credential) => ({ value: credential as MailSignIn, metadata: (credential as MailSignIn).service }),
						ctx,
					);
					await self.tx((tx) => tx.put(services, { account, service }), ctx);
					await keepOnly(account, token, ctx);
					// The watch goes on, and looks at once.
					await self.tx(async (tx) => {
						const watch: Watch | null = (await tx.get(accounts, { account }))?.watch ?? null;
						if (watch !== null)
							tx.update(accounts, { account }, { watch: { ...watch, trouble: null, nextCheckAt: Date.now() } });
					}, ctx);
					return null;
				},
				signOut: async ({ account }, ctx) => {
					await self.tx((tx) => {
						// The next mailbox starts with a trial.
						tx.update(accounts, { account }, { mayChange: false, session: "", watch: null, undelivered: "" });
						tx.delete(moves, { account });
						tx.deleteWhere(toldEmails, (row) => eq(row.account, account));
					}, ctx);
					await keepOnly(account, "", ctx);
					return null;
				},
				mailboxLabels: async ({ account }, ctx) => {
					const there = await inMailbox(account, () => Mailbox.use((mailbox) => mailbox.labels), ctx);
					return { labels: [...there] };
				},
				setLabels: async ({ account, labels }, ctx) => {
					const wanted = [...new Set(labels)];
					const there = await inMailbox(account, () => Mailbox.use((mailbox) => mailbox.labels), ctx);
					const allowed = (await read(account, ctx))?.labels ?? [];
					const unknown = wanted.filter((name) => !there.includes(name) && !allowed.includes(name));
					if (unknown.length > 0)
						throw invalid("args", `mail: the mailbox has no label ${unknown.join(", ")}`, {
							message: messages.message("unknownLabel", unknown.map((name) => `"${name}"`).join(", ")),
						});
					await self.tx(async (tx) => {
						tx.update(accounts, { account }, { labels: wanted });
						const rule = await tx.get(moves, { account });
						if (rule !== undefined && !(wanted.includes(rule.fromLabel) && wanted.includes(rule.toLabel)))
							tx.delete(moves, { account });
					}, ctx);
					return null;
				},
				setMoveRule: async ({ account, rule }, ctx) => {
					await self.tx(async (tx) => {
						if (rule === null) return tx.delete(moves, { account });
						const { from, to } = rule;
						const allowed: Account["labels"] = (await tx.get(accounts, { account }))?.labels ?? [];
						if (!allowed.includes(from) || !allowed.includes(to))
							throw invalid("args", "mail: a move is between two of the labels agents may use", {
								message: messages.message("moveNeedsAllowedLabels"),
							});
						if (from === to)
							throw invalid("args", "mail: a move is between two different labels", {
								message: messages.message("moveNeedsTwoLabels"),
							});
						tx.put(moves, { account, fromLabel: from, toLabel: to });
					}, ctx);
					return null;
				},
				setMayChange: async ({ account, mayChange }, ctx) => {
					await update(account, { mayChange }, ctx);
					return null;
				},
				search: async ({ account, asked: { query: words, page = null } }, ctx) => {
					const found = await inMailbox(
						account,
						() => Mailbox.use((mailbox) => mailbox.search({ query: words, page })),
						ctx,
					);
					return { ...found, emails: found.emails.map(withTime) };
				},
				readEmail: async ({ account, email }, ctx) => {
					const { preview: _, ...found } = await inMailbox(
						account,
						() => Mailbox.use((mailbox) => mailbox.read(email)),
						ctx,
					);
					return { ...withTime(found), text: found.text.slice(0, TEXT_MAX), cut: found.text.length > TEXT_MAX };
				},
				sort: async ({ account, asked: { email, label = null, markRead = false } }, ctx) => {
					const sorted = await sortInTurn(account, () =>
						inMailbox(
							account,
							({ labels, mayChange }) => sortEmail({ id: email, label, markRead }, { labels, mayChange }),
							ctx,
						),
					);
					return answerOf(sorted);
				},
				move: async ({ account, email }, ctx) => {
					const moved = await sortInTurn(account, async () => {
						const kept = await self.tx((tx) => tx.get(moves, { account }), ctx);
						const rule = kept === undefined ? null : ruleOf(kept);
						return inMailbox(account, ({ mayChange }) => moveEmail(email, { rule, mayChange }), ctx);
					});
					return answerOf(moved);
				},
				draft: async ({ account, asked: { to, cc = [], subject, body, answers = null } }, ctx) => {
					if ((await read(account, ctx))?.mayChange === false)
						throw failure(
							"trial",
							"Trial: agents may not write in this mailbox yet. Show the person the text here.",
						);
					return inMailbox(
						account,
						() => Mailbox.use((mailbox) => mailbox.draft({ to, cc, subject, body, answers })),
						ctx,
						"The draft may have been saved all the same: have the person look among the drafts before you try again.",
					);
				},
				watch: async ({ account, session }, ctx) => {
					const now = Date.now();
					const before = await read(account, ctx);
					const isFree = before === undefined || before.session === "" || !(await mayBeTold(before, ctx));
					const other = await self.tx(async (tx) => {
						const current: Account | undefined = await tx.get(accounts, { account });
						if (current === undefined || current.session === session) return false;
						if (current.session !== "" && current.watch !== null) {
							if (!isFree || current.session !== before?.session) return true;
							tx.update(accounts, { account }, { session, watch: handedOver(current.watch), undelivered: "" });
							return false;
						}
						tx.update(accounts, { account }, { session, watch: startedAt(now), undelivered: "" });
						return false;
					}, ctx);
					if (other)
						throw failure(
							"watched",
							"Another chat is told of this mailbox's email. A person can stop that in its settings.",
						);
					return null;
				},
				unwatch: async ({ account, session }, ctx) => {
					await self.tx(async (tx) => {
						const current: Account | undefined = await tx.get(accounts, { account });
						if (current === undefined || (session !== undefined && current.session !== session)) return;
						tx.update(accounts, { account }, { session: "", watch: null, undelivered: "" });
					}, ctx);
					return null;
				},
				forgetSession: async ({ session }, ctx) => {
					await self.tx((tx) => {
						tx.updateWhere(accounts, (row) => eq(row.session, session), {
							session: "",
							watch: null,
							undelivered: "",
						});
					}, ctx);
					return null;
				},
			};
		},
		// Untraced: sign-ins and mail pass through.
		{ untraced: true },
	);
}

const vaultProblem = (error: unknown): MailProblem =>
	valueUnavailable(error)
		? new SignInEnded({ reason: "Roam lost the saved sign-in." })
		: new MailUnavailable({ reason: "Roam's vault can't be read just now." });

/** Runs the works of one account one after the other, each once those before it are over. */
function turns(): <A>(account: AccountId, work: () => Promise<A>) => Promise<A> {
	const last = new Map<AccountId, Promise<unknown>>();
	return (account, work) => {
		const turn = (last.get(account) ?? Promise.resolve()).then(work, work);
		last.set(account, turn);
		const over = (): void => {
			if (last.get(account) === turn) last.delete(account);
		};
		turn.then(over, over);
		return turn;
	};
}

const ruleOf = ({ fromLabel, toLabel }: { readonly fromLabel: string; readonly toLabel: string }) => ({
	from: fromLabel,
	to: toLabel,
});

const answerOf = ({ outcome, reason, email: { from, subject, labels, unread, link } }: Sorted) => ({
	outcome,
	reason,
	from,
	subject,
	labels,
	unread,
	link,
});

const viewOf = ({ signIn, labels, mayChange, session, watch, undelivered }: Account): AccountFacts => ({
	signedIn: signIn !== "",
	labels,
	mayChange,
	watching:
		watch === null
			? null
			: {
					// Cast: written from a chat's own id.
					session: session as SessionId,
					checkedAt: epochOf(watch.checkedAt),
					trouble: watch.trouble?.reason ?? (undelivered === "" ? null : undelivered),
				},
});

const withTime = <Email extends Pick<EmailSummary, "receivedAt" | "labels">>(email: Email) => ({
	...email,
	labels: [...email.labels],
	receivedAt: new Date(email.receivedAt).toISOString(),
});

type FailureKind = "not-connected" | "signed-out" | "unavailable" | "refused" | "trial" | "watched";

/** An error for whoever called, people and agents alike. */
const failure = (kind: FailureKind, reason: string): PluginError =>
	new PluginError(mailPlugin.id(kind), `mail: ${reason}`, { message: messages.message("problem", reason) });
