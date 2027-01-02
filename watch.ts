// What a watched mailbox knows, and how each step changes it. A watch tells one chat once about each email that arrives
// in the inbox, and about a mailbox that can't be checked. Nothing here reads mail or stores anything.

import type { Inbox, MailProblem } from "./mailbox.ts";

/** A minute, shorter in tests. */
export const minuteMs = (): number => Number(process.env.MAIL_MINUTE_MS ?? 60_000);

/** How often a mailbox is checked. Google's free 5,000 requests a day allow for it: a search counts as ten. */
const checkEveryMs = (): number => 5 * minuteMs();

/**
 * How far back a check looks, so that an email Google shows late is still found. Google searches whole days: a little
 * less than one keeps the next check within the first.
 */
const LOOK_BACK_MS = 23 * 3_600_000;

/** How long a mailbox may fail before the chat hears of it: most failures pass by themselves. */
const PATIENCE_MS = 3_600_000;

/** What the chat is to be told. */
export type News =
	| { readonly _tag: "NewEmails"; readonly emails: string[]; readonly heldBack: number }
	| { readonly _tag: "Failing"; readonly reason: string; readonly since: number };

export type Trouble = { readonly reason: string; readonly since: number; readonly told: Told };

/** What of a trouble the chat has heard. */
type Told = "nothing" | "it fails" | "sign in again";

export type Watch = {
	/** When the chat asked to be told: what arrived before is not news. */
	readonly since: number;
	/** The last check that worked; the start of the watch before the first. */
	readonly checkedAt: number;
	readonly nextCheckAt: number;
	/** How many conversations the service said it held back at the last check; null before the first. */
	readonly heldBack: number | null;
	readonly trouble: Trouble | null;
	/** Not handed over yet. Until it is, nothing new is looked for, so it is told under the same id, once. */
	readonly message: { readonly id: string; readonly news: News } | null;
};

export const startedAt = (now: number): Watch => ({
	since: now,
	checkedAt: now,
	nextCheckAt: now + checkEveryMs(),
	heldBack: null,
	trouble: null,
	message: null,
});

/** The watch of a chat that can't be told any more, for another chat: what came meanwhile is told, and any trouble anew. */
export const handedOver = (watch: Watch): Watch => ({
	...watch,
	trouble: watch.trouble === null ? null : { ...watch.trouble, told: "nothing" },
});

/** The earliest arrival the next check asks for. It reaches back over the time Roam was off. */
export const lookFrom = ({ since, checkedAt }: Watch): number => Math.max(since, checkedAt - LOOK_BACK_MS);

/** The watch after an inbox was read, `known` being the emails it was told of before. */
export function afterInbox(
	watch: Watch,
	{ arrivals, heldBack }: Inbox,
	{ known, now, messageId }: { readonly known: ReadonlySet<string>; readonly now: number; readonly messageId: string },
): Watch {
	const emails = arrivals.map(({ id }) => id).filter((id) => !known.has(id));
	const newlyHeldBack = Math.max(0, heldBack - (watch.heldBack ?? heldBack));
	return {
		...watch,
		checkedAt: now,
		nextCheckAt: now + checkEveryMs(),
		heldBack,
		trouble: null,
		message:
			emails.length === 0 && newlyHeldBack === 0
				? null
				: { id: messageId, news: { _tag: "NewEmails", emails, heldBack: newlyHeldBack } },
	};
}

/** The watch after the inbox couldn't be read. An ended sign-in is told at once: only the person can mend it. */
export function afterProblem(
	watch: Watch,
	problem: MailProblem,
	{ now, messageId }: { readonly now: number; readonly messageId: string },
): Watch {
	const since = watch.trouble?.since ?? now;
	const told = watch.trouble?.told ?? "nothing";
	const tells = tellsOf(problem, now - since);
	const tellsNow = tells !== "nothing" && told !== "sign in again" && tells !== told;
	return {
		...watch,
		nextCheckAt: now + checkEveryMs(),
		trouble: { reason: problem.reason, since, told: tellsNow ? tells : told },
		message: tellsNow ? { id: messageId, news: { _tag: "Failing", reason: problem.reason, since } } : null,
	};
}

const tellsOf = (problem: MailProblem, failingFor: number): Told => {
	if (problem._tag === "SignInEnded") return "sign in again";
	return failingFor >= PATIENCE_MS ? "it fails" : "nothing";
};

/** What the agent is woken with (English: prompts are never translated). Strangers' words are left for it to read. */
export function wakeText(news: News, account: { readonly id: string; readonly name: string }): string {
	const mailbox = `mailbox "${account.name}" (account ${account.id})`;
	switch (news._tag) {
		case "NewEmails": {
			const { emails, heldBack } = news;
			const parts = [
				emails.length === 0
					? ""
					: `${emails.length} new email${emails.length === 1 ? "" : "s"} in ${mailbox}. Handle each one the way your ` +
						`instructions say; this is the only time you are told of them. Their ids: ${emails.join(", ")}`,
				heldBack === 0
					? ""
					: `The mail service held back ${heldBack} conversation${heldBack === 1 ? "" : "s"} in ${mailbox} that it ` +
						"finds suspicious or can't decrypt. You can't read them. Tell the person to look in the mailbox themselves.",
			];
			return parts.filter((part) => part !== "").join("\n\n");
		}
		case "Failing":
			return (
				`The ${mailbox} can't be checked since ${new Date(news.since).toISOString()}: ${news.reason} New email is ` +
				"not noticed until this is mended. Tell the person. If a new sign-in is needed, they do it in the account's " +
				"settings. What arrived meanwhile is told afterwards."
			);
	}
}
