// What the plugin needs of a mail service, whichever it is. Gmail's side is `gmail.ts`; another service is one more layer.
// Effect is imported by module everywhere: Roam can't build a plugin with all of it.

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The person has to sign in again: the sign-in ended, or it never allowed this. */
export class SignInEnded extends Schema.TaggedError<SignInEnded>()("SignInEnded", { reason: Schema.String }) {}

/** The service said no, or answered something unreadable: trying again changes nothing. */
export class MailRefused extends Schema.TaggedError<MailRefused>()("MailRefused", { reason: Schema.String }) {}

/** The service didn't answer, or asked to wait. */
export class MailUnavailable extends Schema.TaggedError<MailUnavailable>()("MailUnavailable", {
	reason: Schema.String,
}) {}

export type MailProblem = SignInEnded | MailRefused | MailUnavailable;

/** An email in the inbox and when it arrived there. */
export type Arrival = { readonly id: string; readonly receivedAt: number };

/** An email without its text. */
export type EmailSummary = {
	readonly id: string;
	readonly conversation: string;
	readonly from: string;
	readonly subject: string;
	/** Its first words. */
	readonly preview: string;
	readonly receivedAt: number;
	/** The names of the person's own labels on it. */
	readonly labels: string[];
	readonly unread: boolean;
	readonly inInbox: boolean;
	/** Opens it in the service's own page. */
	readonly link: string;
};

export type Email = EmailSummary & {
	readonly to: string[];
	readonly cc: string[];
	readonly text: string;
	/** The names of its attached files. */
	readonly attachments: string[];
};

/** What is in the inbox, and how many conversations the service says it held back (it may hold back more without a word). */
export type Inbox = { readonly arrivals: readonly Arrival[]; readonly heldBack: number };

/** One page of a search; `next` asks for the page after it, null on the last. */
export type Found = {
	readonly emails: readonly EmailSummary[];
	readonly next: string | null;
	/** How many conversations the service says it held back. */
	readonly heldBack: number;
};

/** What to change on an email. Nothing else can be changed: no label goes, and nothing becomes unread. */
export type Change = { readonly id: string; readonly addLabel: string | null; readonly markRead: boolean };

/** The one way a label goes: `from` is taken off an email and `to` put on it. Both are names. */
export type Move = { readonly id: string; readonly from: string; readonly to: string };

export type Draft = {
	readonly to: readonly string[];
	readonly cc: readonly string[];
	readonly subject: string;
	readonly body: string;
	/** The email it answers; null starts a conversation. */
	readonly answers: string | null;
};

/**
 * Waits for new email: calls `tell` once it listens and then each time the inbox may hold something new. It goes on
 * until it is interrupted or the connection is lost.
 */
export type Listen = (tell: () => void) => Effect.Effect<never, MailProblem>;

/** One person's mailbox. It can't send, archive, delete or make labels: there is no call for it. */
export class Mailbox extends Context.Service<
	Mailbox,
	{
		/** The emails in the inbox that arrived at `since` or later, oldest first. */
		readonly inbox: (since: number) => Effect.Effect<Inbox, MailProblem>;
		/** Searches in the service's own search language. */
		readonly search: (asked: {
			readonly query: string;
			readonly page: string | null;
		}) => Effect.Effect<Found, MailProblem>;
		readonly read: (id: string) => Effect.Effect<Email, MailProblem>;
		/** The names of the labels the person made. */
		readonly labels: Effect.Effect<readonly string[], MailProblem>;
		/** Asking twice for the same change is the same as asking once. */
		readonly change: (change: Change) => Effect.Effect<void, MailProblem>;
		/** Moves an email between two labels. Nothing else of it changes, and it may be outside the inbox. */
		readonly move: (move: Move) => Effect.Effect<void, MailProblem>;
		/** Saves a draft and answers where the person can open it. */
		readonly draft: (draft: Draft) => Effect.Effect<{ readonly link: string }, MailProblem>;
	}
>()("j10t-mail/Mailbox") {}
