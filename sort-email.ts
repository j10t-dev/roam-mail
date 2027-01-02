// What an agent may do to an email: give it one of the allowed labels, mark it as read, and move it between the two
// labels a person named for that. Everything else a person forbade is not written here as an instruction: there is no
// way to ask for it.

import * as Effect from "effect/Effect";
import { type Email, Mailbox, type MailProblem, MailUnavailable } from "./mailbox.ts";

export type SortRules = {
	/** The labels agents may give, by name. An email gets one of them at most. */
	readonly labels: readonly string[];
	/** False while the person only wants to see what an agent would do. */
	readonly mayChange: boolean;
};

export type SortRequest = { readonly id: string; readonly label: string | null; readonly markRead: boolean };

/** How it ended, with the email as it is afterwards. */
export type Sorted = {
	/**
	 * `changed`: read again and right. `would change`: a trial, nothing was done. `unchanged`: nothing was done, for
	 * `reason`. `unclear`: a change was asked for and not all of it shows.
	 */
	readonly outcome: "changed" | "would change" | "unchanged" | "unclear";
	readonly reason: string;
	readonly email: Email;
};

/** The one move between two labels that a person may allow. */
export type MoveRules = {
	/** Null: no label is ever taken off. */
	readonly rule: { readonly from: string; readonly to: string } | null;
	readonly mayChange: boolean;
};

/**
 * Sorts an email, then reads it again: the answer says what is so, not what was asked. Two sorts of one mailbox must
 * not run at once, or both could find an email without a label and give it one.
 */
export const sortEmail = Effect.fn("sortEmail")(function* (
	{ id, label, markRead }: SortRequest,
	{ labels, mayChange }: SortRules,
): Effect.fn.Return<Sorted, MailProblem, Mailbox> {
	const mailbox = yield* Mailbox;
	const before = yield* mailbox.read(id);
	const unchanged = (reason: string): Sorted => ({ outcome: "unchanged", reason, email: before });

	if (!before.inInbox) return unchanged("It is not in the inbox. Only emails in the inbox are sorted.");
	if (label !== null && !labels.includes(label))
		return unchanged(
			`"${label}" is not one of the labels agents may give: ${labels.join(", ") || "there are none"}.`,
		);
	const given = before.labels.find((each) => labels.includes(each));
	if (label !== null && given !== undefined && given !== label)
		return unchanged(`It already has the label "${given}", which stays.`);

	const addLabel = given === label ? null : label;
	const becomesRead = markRead && before.unread;
	if (addLabel === null && !becomesRead) return unchanged("It is that way already.");
	if (addLabel !== null && !(yield* mailbox.labels).includes(addLabel))
		return unchanged(
			`The mailbox no longer has a label called "${addLabel}". A person corrects the account's settings.`,
		);
	if (!mayChange) return trial(before);

	yield* mailbox.change({ id, addLabel, markRead: becomesRead }).pipe(Effect.mapError(unlessRefused));
	const after = yield* mailbox.read(id).pipe(Effect.mapError(maybeChanged));
	return readBack(after, (addLabel === null || after.labels.includes(addLabel)) && !(becomesRead && after.unread));
});

/**
 * Moves an email from one label to another, as the person allowed, then reads it again. The email may have left the
 * inbox: what waits is often archived. Runs in turn with the sorts of its mailbox.
 */
export const moveEmail = Effect.fn("moveEmail")(function* (
	id: string,
	{ rule, mayChange }: MoveRules,
): Effect.fn.Return<Sorted, MailProblem, Mailbox> {
	const mailbox = yield* Mailbox;
	const before = yield* mailbox.read(id);
	const unchanged = (reason: string): Sorted => ({ outcome: "unchanged", reason, email: before });

	if (rule === null) return unchanged("No move is allowed. A person allows one in the account's settings.");
	const { from, to } = rule;
	if (!before.labels.includes(from)) return unchanged(`It doesn't have the label "${from}".`);
	if (!(yield* mailbox.labels).includes(to))
		return unchanged(`The mailbox no longer has a label called "${to}". A person corrects the account's settings.`);
	if (!mayChange) return trial(before);

	yield* mailbox.move({ id, from, to }).pipe(Effect.mapError(unlessRefused));
	const after = yield* mailbox.read(id).pipe(Effect.mapError(maybeChanged));
	return readBack(after, after.labels.includes(to) && !after.labels.includes(from));
});

const trial = (email: Email): Sorted => ({
	outcome: "would change",
	reason: "Trial: agents may not change this mailbox yet.",
	email,
});

/** A refusal says that nothing changed; an answer that never came says nothing. */
const unlessRefused = (problem: MailProblem): MailProblem =>
	problem._tag === "MailUnavailable" ? maybeChanged(problem) : problem;

/** How a change ended, by the email as it was read afterwards. */
const readBack = (email: Email, isRight: boolean): Sorted =>
	isRight
		? { outcome: "changed", reason: "", email }
		: { outcome: "unclear", reason: "Not all of the change shows. Report the email as it is here.", email };

const maybeChanged = ({ reason }: MailProblem): MailUnavailable =>
	new MailUnavailable({ reason: `The email may have been changed: read it before you report it. ${reason}` });
