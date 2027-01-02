// A search as typed in Gmail, in IMAP's words: the part of Gmail's search that a mail server on this computer knows too.

import type { ImapPart } from "./imap.ts";

export type Search = {
	/** Where to look: a folder, a label by name, or everything but spam and trash. */
	readonly place: { readonly _tag: "Everywhere" } | { readonly _tag: "Folder" | "Label"; readonly name: string };
	readonly criteria: readonly ImapPart[];
};

/** What a search can't be read as: why, for whoever wrote it. */
export class UnknownSearch extends Error {}

/** The words a search may use, for the agents' tool. */
export const SEARCH_WORDS =
	'from: to: subject: label: is:unread is:read in:inbox in:sent in:archive newer_than:7d older_than:7d after:2026/12/31 before:2026/12/31, and plain or "quoted" words in plain letters only (no é or ü); only one in: or label:, no OR, no minus. A word in an email\'s text can be missed';

const FOLDERS = new Map([
	["inbox", "INBOX"],
	["sent", "Sent"],
	["archive", "Archive"],
	["drafts", "Drafts"],
]);
const DAY_MS = 86_400_000;

/** Reads `words`, `now` being what ages are counted from. Throws `UnknownSearch`. */
export function parseSearch(words: string, now: number): Search {
	let place: Search["place"] | undefined;
	const criteria: ImapPart[] = [];
	for (const [whole, name = "", quoted, plain] of words.matchAll(/(?:([a-z_]+):)?(?:"([^"]*)"|(\S+))/gi)) {
		const value = quoted ?? plain ?? "";
		// Bridge looks through emails as they travel, where other letters are written in a code.
		if (value === "" || !/^[ -~]*$/.test(value)) throw unknown(whole);
		switch (name.toLowerCase()) {
			case "":
				if (whole === "OR" || whole === "AND" || /^[-({]/.test(whole)) throw unknown(whole);
				criteria.push("TEXT", { text: value });
				break;
			case "from":
			case "to":
			case "subject":
				criteria.push(name.toUpperCase(), { text: value });
				break;
			case "label":
				if (place !== undefined) throw unknown(whole);
				place = { _tag: "Label", name: value };
				break;
			case "in": {
				const folder = FOLDERS.get(value.toLowerCase());
				if (folder === undefined || place !== undefined) throw unknown(whole);
				place = { _tag: "Folder", name: folder };
				break;
			}
			case "is":
				if (value !== "unread" && value !== "read") throw unknown(whole);
				criteria.push(value === "unread" ? "UNSEEN" : "SEEN");
				break;
			case "newer_than":
				criteria.push("SINCE", imapDay(now - ageOf(value, whole)));
				break;
			case "older_than":
				criteria.push("BEFORE", imapDay(now - ageOf(value, whole)));
				break;
			case "after":
				criteria.push("SINCE", imapDay(dayOf(value, whole)));
				break;
			case "before":
				criteria.push("BEFORE", imapDay(dayOf(value, whole)));
				break;
			default:
				throw unknown(whole);
		}
	}
	return { place: place ?? { _tag: "Everywhere" }, criteria: criteria.length === 0 ? ["ALL"] : criteria };
}

/** A day as IMAP writes it: 31-Dec-2026. */
export function imapDay(time: number): string {
	const [, day, month, year] = new Date(time).toUTCString().split(" ");
	return `${Number(day)}-${month}-${year}`;
}

const unknown = (word: string): UnknownSearch =>
	new UnknownSearch(`This mailbox can't search for "${word}". It knows ${SEARCH_WORDS}.`);

function ageOf(value: string, whole: string): number {
	const [, count, unit] = /^(\d+)([dmy])$/.exec(value) ?? [];
	if (count === undefined) throw unknown(whole);
	return Number(count) * (unit === "d" ? 1 : unit === "m" ? 30 : 365) * DAY_MS;
}

function dayOf(value: string, whole: string): number {
	const [, year, month, day] = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value) ?? [];
	const time = Date.UTC(Number(year), Number(month) - 1, Number(day));
	if (Number.isNaN(time)) throw unknown(whole);
	return time;
}
