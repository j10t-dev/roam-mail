// What an agent may do to an email: give it one of the allowed labels and mark it as read. Everything else a person
// forbade is not written here as an instruction: there is no way to ask for it.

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
	if (!mayChange)
		return { outcome: "would change", reason: "Trial: agents may not change this mailbox yet.", email: before };

	yield* mailbox
		.change({ id, addLabel, markRead: becomesRead })
		// A refusal says that nothing changed; an answer that never came says nothing.
		.pipe(Effect.mapError((problem) => (problem._tag === "MailUnavailable" ? maybeChanged(problem) : problem)));
	const after = yield* mailbox.read(id).pipe(Effect.mapError(maybeChanged));
	const isRight = (addLabel === null || after.labels.includes(addLabel)) && !(becomesRead && after.unread);
	return isRight
		? { outcome: "changed", reason: "", email: after }
		: { outcome: "unclear", reason: "Not all of the change shows. Report the email as it is here.", email: after };
});

const maybeChanged = ({ reason }: MailProblem): MailUnavailable =>
	new MailUnavailable({ reason: `The email may have been changed: read it before you report it. ${reason}` });
