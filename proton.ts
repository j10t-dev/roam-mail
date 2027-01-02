// Proton Mail as a `Mailbox`, through Proton Mail Bridge on this computer: Proton's own program, which signs in, decrypts
// and speaks IMAP. In it a label is a folder under Labels, and giving one is copying the email there.

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { readEmail } from "./email-text.ts";
import {
	ImapConnection,
	ImapLost,
	type ImapPart,
	ImapRefused,
	type ImapServer,
	ImapSlow,
	ImapStranger,
	type ImapValue,
} from "./imap.ts";
import {
	type Arrival,
	type Change,
	type Draft,
	type Email,
	type EmailSummary,
	type Found,
	type Inbox,
	type Listen,
	Mailbox,
	type MailProblem,
	MailRefused,
	MailUnavailable,
	type Move,
	SignInEnded,
} from "./mailbox.ts";
import { imapDay, parseSearch, UnknownSearch } from "./search-words.ts";
import { minuteMs } from "./watch.ts";

/** What Bridge wants of a mail program. The password is Bridge's own: it opens nothing but Bridge on this computer. */
export type BridgeSignIn = ImapServer & { readonly user: string; readonly password: string };

/** The mailbox behind `signIn`. It connects when it is first used and disconnects with its layer. */
export const layerProton = (signIn: BridgeSignIn): Layer.Layer<Mailbox, MailProblem> =>
	Layer.effect(
		Mailbox,
		Effect.acquireRelease(
			attempt(async () => openBridge(signIn)).pipe(
				// Bridge that has just started knows no account yet.
				Effect.retry({
					times: 1,
					schedule: Schedule.spaced(minuteMs() / 2),
					while: ({ _tag }) => _tag === "SignInEnded",
				}),
			),
			(connection) => Effect.sync(() => connection.close()),
		).pipe(
			Effect.map((connection): Mailbox["Service"] => {
				const bridge = new BridgeMailbox(connection, signIn.user);
				return Mailbox.of({
					inbox: (since) => attempt(async () => bridge.inbox(since)),
					search: ({ query, page }) => attempt(async () => bridge.search(query, page)),
					read: (id) => attempt(async () => bridge.read(id)),
					labels: attempt(async () => bridge.labels()),
					change: (change) => attempt(async () => bridge.change(change)),
					move: (move) => attempt(async () => bridge.move(move)),
					draft: (draft) => attempt(async () => bridge.draft(draft)),
				});
			}),
		),
	);

/** Bridge says when something new is in the inbox; it asks Proton itself every twenty to forty seconds. */
export const listenProton =
	(signIn: BridgeSignIn): Listen =>
	(tell) =>
		Effect.acquireUseRelease(
			attempt(async () => openBridge(signIn)),
			(connection) =>
				attempt(async () => {
					await connection.command("EXAMINE", ["EXAMINE", INBOX]);
					return connection.listen(tell);
				}),
			(connection) => Effect.sync(() => connection.close()),
		);

/** Connects and signs in to Bridge; the connection knows the certificate Bridge showed. */
export async function openBridge(signIn: BridgeSignIn): Promise<ImapConnection> {
	const connection = await ImapConnection.open(signIn);
	try {
		await connection.command("LOGIN", ["LOGIN", { text: signIn.user }, { text: signIn.password }]);
		return connection;
	} catch (error) {
		connection.close();
		throw error instanceof ImapRefused ? new NotSignedIn() : error;
	}
}

/** Bridge doesn't take the sign-in: the account left it, or its password is another. */
export class NotSignedIn extends Error {}

const attempt = <A>(work: () => Promise<A>): Effect.Effect<A, MailProblem> =>
	Effect.tryPromise({ try: work, catch: problemOf });

function problemOf(error: unknown): MailProblem {
	if (error instanceof NotSignedIn)
		return new SignInEnded({ reason: "Proton Mail Bridge doesn't know this account any more." });
	if (error instanceof ImapStranger)
		return new SignInEnded({ reason: "Proton Mail Bridge was set up anew, or another program took its place." });
	if (error instanceof Refusal || error instanceof UnknownSearch) return new MailRefused({ reason: error.message });
	if (error instanceof ImapRefused)
		// Bridge passes on what became of its own request to Proton: 503 PUT https://…, for a move after the step.
		return /^(?:\[[^\]]*\] )?(?:(?:un)?labeling messages: )?5\d\d |no such host|connection|timeout|deadline/i.test(
			error.message,
		)
			? new MailUnavailable({ reason: "Proton can't be reached just now." })
			: new MailRefused({ reason: `Proton Mail Bridge refused: ${error.message}` });
	return new MailUnavailable({
		reason: `Proton Mail Bridge doesn't answer (${error instanceof Error ? error.message : String(error)}).`,
	});
}

/** A refusal of the plugin's own. */
class Refusal extends Error {}

const INBOX = "INBOX";
const EVERYTHING = "All Mail";
const NEVER_SHOWN = ["Spam", "Trash"];
const LABELS = "Labels/";
const PAGE = 20;
const DAY_MS = 86_400_000;
/**
 * An email's own head. Not `BODY[HEADER]`: of an email that holds another one, Bridge then gives the inner head, which a
 * stranger wrote.
 */
const HEAD = "RFC822.HEADER";

/** An email in the folder that is open. */
type Entry = {
	readonly uid: string;
	readonly receivedAt: number;
	readonly unread: boolean;
	/** What was asked of its content. */
	readonly content: Buffer;
};

class BridgeMailbox {
	readonly #connection: ImapConnection;
	readonly #user: string;

	constructor(connection: ImapConnection, user: string) {
		this.#connection = connection;
		this.#user = user;
	}

	async inbox(since: number): Promise<Inbox> {
		// Bridge says when an email arrived to the second.
		const from = Math.floor(since / 1000) * 1000;
		await this.#look(INBOX);
		const uids = await this.#find(["SINCE", imapDay(from - DAY_MS)]);
		const entries = (await this.#entries(uids, HEAD)).filter(({ receivedAt }) => receivedAt >= from);
		return {
			arrivals: entries
				.filter((entry) => protonIdOf(entry) !== "")
				.map((entry): Arrival => ({ id: idOf(entry), receivedAt: entry.receivedAt }))
				.toSorted((a, b) => a.receivedAt - b.receivedAt),
			// What Bridge can't decrypt it shows without an id.
			heldBack: entries.filter((entry) => protonIdOf(entry) === "").length,
		};
	}

	async search(query: string, page: string | null): Promise<Found> {
		const { place, criteria } = parseSearch(query, Date.now());
		if (place._tag === "Label" && !(await this.labels()).includes(place.name))
			throw new Refusal(`The mailbox has no label called "${place.name}".`);
		await this.#look(
			place._tag === "Everywhere" ? EVERYTHING : place._tag === "Label" ? LABELS + place.name : place.name,
		);
		const first = Number(page ?? 0);
		const found = (await this.#entries(await this.#find(criteria).catch(tooSlow), "FLAGS")).toSorted(newestFirst);
		const shown = found.slice(first, first + PAGE);
		const entries = await this.#entries(
			shown.map(({ uid }) => uid),
			HEAD,
		);
		const places = await this.#places(entries);
		const emails = await Promise.all(
			entries
				.toSorted(newestFirst)
				.filter((entry) => !NEVER_SHOWN.some((folder) => places.get(folder)?.has(protonIdOf(entry)) === true))
				.map(async (entry) => summaryOf(entry, await readEmail(entry.content), places)),
		);
		return { emails, next: found.length > first + PAGE ? String(first + PAGE) : null, heldBack: 0 };
	}

	async read(id: string): Promise<Email> {
		const wanted = wantedOf(id);
		await this.#look(EVERYTHING);
		const uid = (await this.#uidsOf([wanted.receivedAt])).get(wanted.protonId);
		const [entry] = uid === undefined ? [] : await this.#entries([uid], "BODY.PEEK[]");
		if (entry === undefined) throw new Refusal("There is no such email.");
		const places = await this.#places([entry]);
		if (NEVER_SHOWN.some((folder) => places.get(folder)?.has(wanted.protonId) === true))
			throw new Refusal("That email is in Spam or Trash, which agents don't read.");
		const email = await readEmail(entry.content);
		const { to, cc, text, attachments } = email;
		return { ...summaryOf(entry, email, places), preview: text.slice(0, 200), to, cc, text, attachments };
	}

	async labels(): Promise<readonly string[]> {
		// Bridge takes a counted block here for a folder's name.
		const { lines } = await this.#connection.command("LIST", ["LIST", '""', `"${LABELS}*"`]);
		return lines
			.filter((line) => !line.some((value) => Array.isArray(value) && value.includes("\\Noselect")))
			.map((line) => labelOf(String(line.at(-1))));
	}

	async change({ id, addLabel, markRead }: Change): Promise<void> {
		const { protonId, receivedAt } = wantedOf(id);
		if (addLabel !== null && !(await this.labels()).includes(addLabel))
			throw new Refusal(`The mailbox has no label called "${addLabel}".`);
		await this.#connection.command("SELECT", ["SELECT", INBOX]);
		const uid = (await this.#uidsOf([receivedAt])).get(protonId);
		if (uid === undefined) throw new Refusal("It is not in the inbox any more.");
		if (addLabel !== null) await this.#connection.command("COPY", ["UID COPY", uid, folderText(LABELS + addLabel)]);
		if (!markRead) return;
		try {
			await this.#connection.command("FETCH", ["UID STORE", uid, "+FLAGS", "(\\Seen)"]);
		} catch (error) {
			// The label is there by now: this is no plain refusal.
			throw addLabel === null ? error : new ImapLost(error instanceof Error ? error.message : String(error));
		}
	}

	async move({ id, from, to }: Move): Promise<void> {
		const { protonId, receivedAt } = wantedOf(id);
		if (!(await this.labels()).includes(to)) throw new Refusal(`The mailbox has no label called "${to}".`);
		await this.#connection.command("SELECT", ["SELECT", folderText(LABELS + from)]);
		const uid = (await this.#uidsOf([receivedAt])).get(protonId);
		if (uid === undefined) throw new Refusal(`It doesn't have the label "${from}".`);
		try {
			// Bridge gives the label of the folder it goes to, then takes off the one of the folder it leaves.
			await this.#connection.command("MOVE", ["UID MOVE", uid, folderText(LABELS + to)]);
		} catch (error) {
			// Either step may have happened, so no answer to this is a plain refusal.
			if (problemOf(error)._tag === "MailUnavailable") throw error;
			throw new ImapLost(error instanceof Error ? error.message : String(error));
		}
	}

	async draft({ to, cc, subject, body, answers }: Draft): Promise<{ readonly link: string }> {
		const answered = answers === null ? undefined : await this.#headOf(answers);
		const email = emailText({ from: this.#user, to, cc, subject, body, answered });
		await this.#connection.command("APPEND", ["APPEND", "Drafts", "(\\Draft \\Seen)", { text: email }]);
		return { link: "https://mail.proton.me/u/0/drafts" };
	}

	async #headOf(id: string): Promise<{ readonly messageId: string; readonly references: readonly string[] }> {
		const { protonId, receivedAt } = wantedOf(id);
		await this.#look(EVERYTHING);
		const uid = (await this.#uidsOf([receivedAt])).get(protonId);
		const [entry] = uid === undefined ? [] : await this.#entries([uid], HEAD);
		if (entry === undefined) throw new Refusal("There is no such email to answer.");
		return readEmail(entry.content);
	}

	/** Opens a folder to look only: the server itself then takes no change. */
	async #look(folder: string): Promise<void> {
		await this.#connection.command("EXAMINE", ["EXAMINE", folderText(folder)]);
	}

	async #find(criteria: readonly ImapPart[]): Promise<readonly string[]> {
		const inAnyLanguage = criteria.some((part) => typeof part !== "string") ? ["CHARSET", "UTF-8"] : [];
		const { lines } = await this.#connection.command("SEARCH", ["UID SEARCH", ...inAnyLanguage, ...criteria]);
		return lines.flat().filter((value): value is string => typeof value === "string" && /^\d+$/.test(value));
	}

	async #entries(uids: readonly string[], content: string): Promise<readonly Entry[]> {
		if (uids.length === 0) return [];
		const asked = content === "FLAGS" ? "" : ` ${content}`;
		const { lines } = await this.#connection.command("FETCH", [
			"UID FETCH",
			uids.join(","),
			`(UID FLAGS INTERNALDATE${asked})`,
		]);
		return lines.flatMap((line) => entryOf(line) ?? []);
	}

	/** The emails of the open folder that arrived at these times, by Proton's id. */
	async #uidsOf(times: readonly number[]): Promise<ReadonlyMap<string, string>> {
		const entries = await this.#entries(await this.#find(aroundDays(times)), HEAD);
		return new Map(entries.map((entry) => [protonIdOf(entry), entry.uid]));
	}

	/** Which of the folders that say something about an email hold which of these, by Proton's id. */
	async #places(entries: readonly Entry[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
		const places = new Map<string, ReadonlySet<string>>();
		if (entries.length === 0) return places;
		const times = entries.map(({ receivedAt }) => receivedAt);
		const labels = (await this.labels()).map((label) => LABELS + label);
		for (const folder of [INBOX, ...NEVER_SHOWN, ...labels]) {
			await this.#look(folder);
			places.set(folder, new Set((await this.#uidsOf(times)).keys()));
		}
		return places;
	}
}

/** A search by words makes Bridge read every email of the place. */
const tooSlow = (error: unknown): never => {
	if (!(error instanceof ImapSlow)) throw error;
	throw new Refusal("Bridge needs too long for this search. Look in a smaller place: add in:inbox or label:.");
};

const newestFirst = (a: Entry, b: Entry): number => b.receivedAt - a.receivedAt || Number(b.uid) - Number(a.uid);

/** An email's id: when it arrived and Proton's own id, so that it is found in any folder without reading all of it. */
const idOf = (entry: Entry): string => `${entry.receivedAt / 1000}.${protonIdOf(entry)}`;

function wantedOf(id: string): { readonly receivedAt: number; readonly protonId: string } {
	const [, seconds, protonId] = /^(\d{1,12})\.([\w-]{16,120}={0,2})$/.exec(id) ?? [];
	if (seconds === undefined || protonId === undefined) throw new Refusal("That is not the id of an email here.");
	return { receivedAt: Number(seconds) * 1000, protonId };
}

/** Proton's id of an email; "" when Bridge gives none. */
const protonIdOf = ({ content }: Entry): string =>
	/^X-Pm-Internal-Id: *([\w-]{16,120}={0,2})\r?$/im.exec(content.toString("latin1"))?.[1] ?? "";

/** The days of these times, each with the one before and after it: servers differ in where a day begins. */
function aroundDays(times: readonly number[]): readonly string[] {
	const days = [...new Set(times.map((time) => Math.floor(time / DAY_MS)))];
	const [first = 0, ...others] = days.map(
		(day) => `(SINCE ${imapDay((day - 1) * DAY_MS)} BEFORE ${imapDay((day + 2) * DAY_MS)})`,
	);
	return [others.reduce((any, day) => `OR ${day} ${any.startsWith("OR") ? `(${any})` : any}`, String(first))];
}

function entryOf(line: readonly ImapValue[]): Entry | undefined {
	const fields = line.find((value): value is readonly ImapValue[] => Array.isArray(value)) ?? [];
	const after = (name: string): ImapValue | undefined =>
		fields.includes(name) ? fields[fields.indexOf(name) + 1] : undefined;
	const flags = after("FLAGS");
	const content = fields.find((value) => Buffer.isBuffer(value));
	const uid = after("UID");
	if (typeof uid !== "string") return undefined;
	return {
		uid,
		receivedAt: Date.parse(String(after("INTERNALDATE"))),
		unread: !(Array.isArray(flags) && flags.includes("\\Seen")),
		content: content ?? Buffer.alloc(0),
	};
}

const summaryOf = (
	entry: Entry,
	{ from, subject, messageId, references }: Awaited<ReturnType<typeof readEmail>>,
	places: ReadonlyMap<string, ReadonlySet<string>>,
): EmailSummary => {
	const protonId = protonIdOf(entry);
	return {
		id: idOf(entry),
		conversation: references.find((id) => !id.endsWith("@protonmail.internalid>")) ?? messageId,
		from,
		subject,
		preview: "",
		receivedAt: entry.receivedAt,
		labels: [...places].flatMap(([folder, emails]) =>
			folder.startsWith(LABELS) && emails.has(protonId) ? [folder.slice(LABELS.length)] : [],
		),
		unread: entry.unread,
		inInbox: places.get(INBOX)?.has(protonId) === true,
		// Bridge doesn't say where an email is in Proton's web app, so the link searches for its subject.
		link: `https://mail.proton.me/u/0/all-mail#keyword=${encodeURIComponent(subject)}`,
	};
};

const folderText = (folder: string): ImapPart => ({ text: toImapName(folder) });
const labelOf = (folder: string): string => fromImapName(folder).slice(LABELS.length);

/** IMAP writes folder names in an alphabet of its own (RFC 3501, 5.1.3). */
const toImapName = (name: string): string =>
	name.replace(/&|[^ -~]+/g, (part) => {
		if (part === "&") return "&-";
		const utf16 = Buffer.from(part, "utf16le").swap16();
		return `&${utf16.toString("base64").replace(/=+$/, "").replaceAll("/", ",")}-`;
	});
const fromImapName = (name: string): string =>
	name.replace(/&([^-]*)-/g, (_whole, coded: string) =>
		coded === "" ? "&" : Buffer.from(coded.replaceAll(",", "/"), "base64").swap16().toString("utf16le"),
	);

type NewEmail = {
	readonly from: string;
	readonly to: readonly string[];
	readonly cc: readonly string[];
	readonly subject: string;
	readonly body: string;
	readonly answered: { readonly messageId: string; readonly references: readonly string[] } | undefined;
};

/** A new email as it travels. Nothing in it can add a line to its head. */
function emailText({ from, to, cc, subject, body, answered }: NewEmail): string {
	for (const address of [...to, ...cc])
		if (!/^[^\s<>",;:\\()[\]]+@[^\s<>",;:\\()[\]]+$/.test(address))
			throw new Refusal(`"${address}" is not a plain email address.`);
	const follows = answered === undefined ? [] : [...answered.references, answered.messageId];
	return [
		`From: ${from}`,
		`To: ${to.join(", ")}`,
		...(cc.length === 0 ? [] : [`Cc: ${cc.join(", ")}`]),
		`Subject: =?utf-8?B?${Buffer.from(subject).toString("base64")}?=`,
		`Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
		...(answered === undefined ? [] : [`In-Reply-To: ${answered.messageId}`, `References: ${follows.join(" ")}`]),
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"Content-Transfer-Encoding: base64",
		"",
		Buffer.from(body).toString("base64").replace(/.{76}/g, "$&\r\n"),
		"",
	].join("\r\n");
}
