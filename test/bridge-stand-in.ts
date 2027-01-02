// Proton Mail Bridge with made-up mail, as far as the plugin uses it. What it answers was copied from the real one:
// `proton.test.ts` runs against both (`MAIL_TEST_BRIDGE`).

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecureContext, TLSSocket } from "node:tls";
import type { BridgeSignIn } from "../proton.ts";

export type MadeUpEmail = {
	readonly from?: string;
	readonly subject: string;
	readonly body?: string;
	readonly type?: string;
	readonly spam?: boolean;
	/** When it arrived; now if left out. The real Bridge takes no other time. */
	readonly receivedAt?: number;
	/** More lines of its head. */
	readonly head?: readonly string[];
};
type Stored = {
	readonly id: string;
	readonly raw: string;
	receivedAt: number;
	seen: boolean;
	readonly in: Map<string, number>;
};

/** What a test does to a mailbox and sees of it, whichever Bridge is behind it. */
export type MadeUpProton = {
	readonly signIn: BridgeSignIn;
	readonly arrives: (email: MadeUpEmail) => Promise<void>;
	/** Each email's subject, with its labels and folders, and whether it is unread. */
	readonly emails: () => Promise<
		readonly { readonly subject: string; readonly unread: boolean; readonly in: readonly string[] }[]
	>;
	readonly unreachable: (is: boolean) => Promise<void>;
	readonly endSignIn: () => Promise<void>;
	readonly close: () => Promise<void>;
};

export const LABELS = ["Needs me", "Waiting", "People", "Keep", "Jobs", "Noise"];

export const rawOf = ({
	from = "Ada <ada@example.com>",
	subject,
	body = "Hello",
	type = "text/plain",
	head = [],
}: MadeUpEmail): string =>
	[
		`From: ${from}`,
		"To: me@proton.local",
		`Subject: ${subject}`,
		"Date: Thu, 01 Jan 2026 10:00:00 +0000",
		`Content-Type: ${type}; charset=utf-8`,
		...head,
		"",
		body,
		"",
	].join("\r\n");

/** Starts the stand-in on a free port. */
export async function bridgeStandIn(): Promise<
	MadeUpProton & {
		/** Labels go on working; marking as read is refused. */
		readonly refuseReadMarks: () => void;
		/** How many programs listen for new email now. */
		readonly listeners: () => number;
		/** Every connection breaks; new ones work. */
		readonly breakConnections: () => void;
	}
> {
	const folder = mkdtempSync(join(tmpdir(), "mail-bridge-"));
	const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
	const made = "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=127.0.0.1";
	execFileSync(
		"openssl",
		[...made.split(" "), "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert],
		{
			stdio: "ignore",
		},
	);
	const context = createSecureContext({ key: readFileSync(key), cert: readFileSync(cert) });
	const certificate = readFileSync(cert, "utf8");
	rmSync(folder, { recursive: true });

	const box = new Box();
	const sockets = new Set<Socket>();
	const server: Server = createServer({ noDelay: true }, (socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => {});
		socket.write("* OK [CAPABILITY IMAP4rev1 STARTTLS] stand-in\r\n");
		socket.once("data", (bytes) => {
			const tag = bytes.toString().split(" ")[0];
			socket.write(`${tag} OK Begin TLS negotiation now\r\n`);
			const tls = new TLSSocket(socket, { isServer: true, secureContext: context });
			tls.on("error", () => {});
			new Talk(tls, box);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		signIn: { host: "127.0.0.1", port, certificate, user: "me@proton.local", password: "bridge-password" },
		arrives: async (email) => box.arrives(email),
		emails: async () =>
			box.emails.map((email) => ({
				subject: /^Subject: (.*)$/m.exec(email.raw)?.[1]?.trim() ?? "",
				unread: !email.seen,
				in: [...email.in.keys()],
			})),
		listeners: () => box.listeners.size,
		breakConnections: () => {
			for (const socket of sockets) socket.destroy();
		},
		refuseReadMarks: () => {
			box.refusesReadMarks = true;
		},
		unreachable: async (is) => {
			box.unreachable = is;
		},
		endSignIn: async () => {
			box.signedIn = false;
			for (const socket of sockets) socket.destroy();
		},
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => server.close(resolve));
		},
	};
}

class Box {
	readonly emails: Stored[] = [];
	readonly labels = [...LABELS];
	/** Tells each program that listens that its folder changed. */
	readonly listeners = new Set<() => void>();
	signedIn = true;
	unreachable = false;
	refusesReadMarks = false;
	#uid = 0;

	arrives(email: MadeUpEmail): void {
		const id = `made-up-proton-id-${this.emails.length + 1}==`;
		const raw = `X-Pm-Internal-Id: ${id}\r\n${rawOf(email)}`;
		const folders = new Map([
			["All Mail", ++this.#uid],
			[email.spam === true ? "Spam" : "INBOX", ++this.#uid],
		]);
		this.emails.push({ id, raw, receivedAt: email.receivedAt ?? Date.now(), seen: false, in: folders });
		for (const tell of this.listeners) tell();
	}

	put(email: Stored, folder: string): void {
		if (!email.in.has(folder)) email.in.set(folder, ++this.#uid);
	}

	drafts(raw: string): void {
		this.emails.push({
			id: "draft",
			raw,
			receivedAt: Date.now(),
			seen: true,
			in: new Map([["Drafts", ++this.#uid]]),
		});
	}
}

/** One program's conversation with the stand-in. */
class Talk {
	readonly #socket: TLSSocket;
	readonly #box: Box;
	#bytes = Buffer.alloc(0);
	#words: string[] = [];
	/** How long the block is that was announced; undefined between blocks. */
	#block: number | undefined;
	#folder = "";
	#listensAs = "";
	readonly #tell = (): void => this.#say(`${this.#emails().length} EXISTS`);
	#mayChange = false;

	constructor(socket: TLSSocket, box: Box) {
		this.#socket = socket;
		this.#box = box;
		socket.on("data", (bytes) => {
			this.#bytes = Buffer.concat([this.#bytes, bytes]);
			while (this.#hears());
		});
	}

	/** Takes the next block or line from what came in; false when it isn't whole yet. */
	#hears(): boolean {
		if (this.#block !== undefined) {
			if (this.#bytes.length < this.#block) return false;
			this.#words.push(this.#bytes.toString("utf8", 0, this.#block));
			this.#bytes = this.#bytes.subarray(this.#block);
			this.#block = undefined;
		}
		const end = this.#bytes.indexOf("\r\n");
		if (end < 0) return false;
		const line = this.#bytes.toString("utf8", 0, end);
		this.#bytes = this.#bytes.subarray(end + 2);
		// Like the real one, it knows no counted block in LIST.
		const block = / LIST /.test(line) ? null : /\{(\d+)\}$/.exec(line);
		this.#words.push(...(line.slice(0, block?.index).match(/[()]|"[^"]*"|[^\s()"[\]]+(?:\[[^\]]*\])?/g) ?? []));
		if (block !== null) {
			this.#block = Number(block[1]);
			this.#socket.write("+ Ready\r\n");
			return true;
		}
		const [tag = "", first = "", ...rest] = this.#words.splice(0);
		if (first === "IDLE") {
			this.#listensAs = tag;
			this.#box.listeners.add(this.#tell);
			this.#socket.on("close", () => this.#box.listeners.delete(this.#tell));
			this.#socket.write("+ idling\r\n");
			return true;
		}
		if (tag === "DONE") {
			this.#box.listeners.delete(this.#tell);
			this.#socket.write(`${this.#listensAs} OK IDLE\r\n`);
			return true;
		}
		const command = first === "UID" ? `UID ${rest.shift()}` : first;
		this.#socket.write(`${tag} ${this.#answer(command, rest)}\r\n`);
		return true;
	}

	#answer(command: string, words: string[]): string {
		const [first = "", second = ""] = words;
		switch (command) {
			case "LOGIN":
				if (!this.#box.signedIn) return "NO no such user";
				return second === "bridge-password" ? "OK Logged in" : "NO Incorrect login credentials";
			case "LIST":
				this.#say('LIST (\\Noselect \\Unmarked) "/" "Labels/Group"');
				for (const label of this.#box.labels) this.#say(`LIST (\\Unmarked) "/" "Labels/${label}"`);
				return "OK LIST";
			case "SELECT":
			case "EXAMINE":
				if (first === "Labels/Group") return "NO no such mailbox";
				this.#folder = first;
				this.#mayChange = command === "SELECT";
				this.#say(`${this.#emails().length} EXISTS`);
				return `OK [READ-${this.#mayChange ? "WRITE" : "ONLY"}] ${command}`;
			case "UID SEARCH": {
				const matches = matcher(first === "CHARSET" ? words.slice(2) : words);
				const found = this.#emails().filter(([email]) => matches(email));
				this.#say(["SEARCH", ...found.map(([, uid]) => uid)].join(" "));
				return "OK SEARCH";
			}
			case "UID FETCH": {
				const wanted = new Set(first.split(",").map(Number));
				const content = words.find((word) => /^(?:BODY|RFC822)/.test(word));
				for (const [at, [email, uid]] of this.#emails().entries())
					if (wanted.has(uid))
						this.#say(`${at + 1} FETCH (UID ${uid} ${factsOf(email)}${contentOf(email, content)})`);
				return "OK FETCH";
			}
			case "UID COPY":
				return this.#changes(first, (email) => this.#box.put(email, second));
			case "UID MOVE":
				// The real one says which of its two steps failed.
				return this.#changes(
					first,
					(email) => {
						this.#box.put(email, second);
						if (this.#folder !== second) email.in.delete(this.#folder);
					},
					"labeling messages: ",
				);
			case "UID STORE":
				if (this.#box.refusesReadMarks)
					return "NO 429 PUT https://mail.proton.me/api/mail/v4/messages/read: too many requests";
				return this.#changes(first, (email) => {
					email.seen = true;
				});
			case "APPEND":
				this.#box.drafts(words.at(-1) ?? "");
				return "OK [APPENDUID 1 1] APPEND";
			default:
				throw new Error(`The plugin has no business with ${command}`);
		}
	}

	#changes(uid: string, change: (email: Stored) => void, step = ""): string {
		if (!this.#mayChange) return "NO the mailbox is read-only";
		if (this.#box.unreachable)
			return `NO ${step}503 PUT https://mail.proton.me/api/mail/v4/messages: 503 Service Unavailable (Code=0, Status=503)`;
		for (const [email, here] of this.#emails()) if (String(here) === uid) change(email);
		return "OK done";
	}

	#emails(): readonly (readonly [Stored, number])[] {
		return this.#box.emails.flatMap((email) => {
			const uid = email.in.get(this.#folder);
			return uid === undefined ? [] : [[email, uid] as const];
		});
	}

	#say(line: string): void {
		this.#socket.write(`* ${line}\r\n`);
	}
}

const factsOf = ({ seen, receivedAt }: Stored): string => {
	const [, day, month, year, time] = new Date(receivedAt).toUTCString().split(" ");
	return `FLAGS (\\Recent${seen ? " \\Seen" : ""}) INTERNALDATE "${day}-${month}-${year} ${time} +0000"`;
};

function contentOf({ raw }: Stored, asked: string | undefined): string {
	if (asked === undefined) return "";
	const head = `${raw.split("\r\n\r\n")[0]}\r\n\r\n`;
	// Like the real one: BODY[HEADER] of an email that is another one answers the inner head.
	const isAnother = head.includes("Content-Type: message/rfc822");
	const inner = raw.split("\r\n\r\n").slice(1, 2).join("");
	const text = asked === "RFC822.HEADER" ? head : asked.includes("[HEADER") ? (isAnother ? inner : head) : raw;
	return ` ${asked.replace(".PEEK", "")} {${Buffer.byteLength(text)}}\r\n${text}`;
}

type Matches = (email: Stored) => boolean;

/** Reads search criteria: all of them have to match. */
function matcher(words: string[]): Matches {
	const all: Matches[] = [];
	while (words.length > 0 && words[0] !== ")") all.push(nextCriterion(words));
	return (email) => all.every((matches) => matches(email));
}

function nextCriterion(words: string[]): Matches {
	const word = words.shift() ?? "";
	const text = (): string => (words.shift() ?? "").toLowerCase();
	const day = ({ receivedAt }: Stored): number => Math.floor(receivedAt / 86_400_000);
	switch (word) {
		case "(": {
			const inside = matcher(words);
			words.shift();
			return inside;
		}
		case "OR": {
			const [one, other] = [nextCriterion(words), nextCriterion(words)];
			return (email) => one(email) || other(email);
		}
		case "ALL":
			return () => true;
		case "SEEN":
			return ({ seen }) => seen;
		case "UNSEEN":
			return ({ seen }) => !seen;
		case "SINCE":
		case "BEFORE": {
			const limit = Math.floor(Date.parse(`${words.shift()} UTC`) / 86_400_000);
			return word === "SINCE" ? (email) => day(email) >= limit : (email) => day(email) < limit;
		}
		case "TEXT": {
			const wanted = text();
			return ({ raw }) => raw.toLowerCase().includes(wanted);
		}
		case "FROM":
		case "TO":
		case "SUBJECT": {
			const wanted = text();
			const line = new RegExp(`^${word}: (.*)$`, "im");
			return ({ raw }) => line.exec(raw)?.[1]?.toLowerCase().includes(wanted) === true;
		}
		default:
			throw new Error(`The plugin searches for no ${word}`);
	}
}
