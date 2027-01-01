// A connection to a mail server on this computer that speaks IMAP, as far as the plugin needs it. Written for Proton
// Mail Bridge. What people and agents write is always sent as a counted block, so it can't become a command.

import { connect as connectSocket, type Socket } from "node:net";
import { connect as connectTls, type TLSSocket } from "node:tls";

/** The server said no: its words. */
export class ImapRefused extends Error {}

/** The server isn't there, went away or doesn't answer. */
export class ImapLost extends Error {}

/** The server didn't finish a command in time. */
export class ImapSlow extends ImapLost {}

/** Another program answers than the one whose certificate is known: it gets nothing. */
export class ImapStranger extends Error {}

/** A command's part: an IMAP word as it is, or a `text` of someone else's. */
export type ImapPart = string | { readonly text: string | Buffer };

/** A value in an answer: a word, a counted block, a list, or null for NIL. */
export type ImapValue = string | Buffer | null | readonly ImapValue[];

export type ImapAnswer = {
	/** The values of each untagged line whose name is the one asked for, without the name. */
	readonly lines: readonly (readonly ImapValue[])[];
	/** The server's words on the whole command, like `[COPYUID 1 2 3] Done`. */
	readonly words: string;
};

export type ImapServer = {
	readonly host: string;
	readonly port: number;
	/** The certificate the server must show; undefined takes the one it shows, to keep it. */
	readonly certificate: string | undefined;
};

/** How long a command may take. Bridge tries for most of a minute before it says that Proton doesn't answer. */
const COMMAND_MS = 120_000;
const CONNECT_MS = 10_000;
/** How long it listens before it asks anew: servers may hang up after half an hour, and a dead line shows only then. */
const LISTEN_MS = 10 * 60_000;

export class ImapConnection {
	readonly certificate: string;
	readonly #socket: TLSSocket;
	readonly #answers: Answers;
	#last: Promise<unknown> = Promise.resolve();
	#count = 0;

	private constructor(socket: TLSSocket) {
		this.#socket = socket;
		this.#answers = new Answers(socket);
		this.certificate = pemOf(socket.getPeerX509Certificate()?.raw ?? Buffer.alloc(0));
	}

	/** Connects, encrypted: nothing but the request for it goes out in the clear. */
	static async open(server: ImapServer): Promise<ImapConnection> {
		const plain = connectSocket({ host: server.host, port: server.port, noDelay: true });
		const answers = new Answers(plain);
		try {
			await within(CONNECT_MS, answers.next());
			plain.write("a STARTTLS\r\n");
			const started = (await within(CONNECT_MS, answers.next())).toString();
			if (!started.startsWith("a OK")) throw new ImapRefused(started);
			answers.stop();
			return new ImapConnection(await within(CONNECT_MS, secured(plain, server)));
		} catch (error) {
			plain.destroy();
			throw error;
		}
	}

	/** Sends one command and answers its untagged lines called `name`. Commands wait for each other. */
	command(name: string, parts: readonly ImapPart[]): Promise<ImapAnswer> {
		const answer = this.#last.then(
			() => this.#run(name, parts),
			() => this.#run(name, parts),
		);
		this.#last = answer;
		return answer;
	}

	/**
	 * Listens to the folder that is open: calls `tell` once the server listens with it, and at each word of something
	 * new. Ends only by failing. The connection can do nothing else meanwhile.
	 */
	async listen(tell: () => void): Promise<never> {
		let next = this.#answers.next();
		// The server says something new, or nothing for a while.
		const hears = async (ms: number): Promise<Line | undefined> => {
			const line = await within(ms, next).catch((error: unknown) => {
				if (error instanceof ImapSlow) return undefined;
				throw error;
			});
			if (line !== undefined) next = this.#answers.next();
			return line;
		};
		let hasTold = false;
		for (;;) {
			const tag = `a${++this.#count}`;
			this.#socket.write(`${tag} IDLE\r\n`);
			const until = Date.now() + LISTEN_MS;
			for (;;) {
				const line = await hears(Math.max(until - Date.now(), 0));
				if (line === undefined) break;
				if (line.startsWith(tag)) throw new ImapRefused(line.toString());
				if ((line.isContinuation && !hasTold) || line.values().includes("EXISTS")) tell();
				hasTold ||= line.isContinuation;
			}
			this.#socket.write("DONE\r\n");
			for (;;) {
				const line = await hears(CONNECT_MS);
				if (line === undefined) throw new ImapLost("the mail server stopped answering");
				if (line.startsWith(tag)) break;
				if (line.values().includes("EXISTS")) tell();
			}
		}
	}

	close(): void {
		this.#answers.stop();
		this.#socket.destroy();
	}

	async #run(name: string, parts: readonly ImapPart[]): Promise<ImapAnswer> {
		const tag = `a${++this.#count}`;
		const lines: (readonly ImapValue[])[] = [];
		/** Reads up to the line that ends the command, or to the server's wish for the next block. */
		const untilTold = async (): Promise<string | undefined> => {
			for (;;) {
				const line = await within(COMMAND_MS, this.#answers.next());
				if (line.isContinuation) return undefined;
				if (line.startsWith(`${tag} `)) return line.toString().slice(tag.length + 1);
				const values = line.values();
				if (values.includes(name)) lines.push(values.filter((value) => value !== name));
			}
		};
		let text = tag;
		for (const part of parts) {
			if (typeof part === "string") {
				text += ` ${part}`;
				continue;
			}
			const block = Buffer.from(part.text);
			this.#socket.write(`${text} {${block.length}}\r\n`);
			const ended = await untilTold();
			if (ended !== undefined) throw new ImapRefused(ended);
			this.#socket.write(block);
			text = "";
		}
		this.#socket.write(`${text}\r\n`);
		const ended = await untilTold();
		if (ended === undefined) throw new ImapLost("the mail server answered out of turn");
		const [, outcome, words = ""] = /^(\S+) ?(.*)$/s.exec(ended) ?? [];
		if (outcome !== "OK") throw new ImapRefused(words);
		return { lines, words };
	}
}

const secured = (socket: Socket, { host, certificate }: ImapServer): Promise<TLSSocket> =>
	new Promise((resolve, reject) => {
		const tls = connectTls(
			certificate === undefined ? { socket, rejectUnauthorized: false } : { socket, host, ca: certificate },
			() => {
				resolve(tls);
			},
		);
		tls.once("error", (error) => {
			reject(certificate === undefined ? error : new ImapStranger(error.message));
		});
	});

const pemOf = (certificate: Buffer): string =>
	`-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`;

async function within<A>(ms: number, work: Promise<A>): Promise<A> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new ImapSlow("the mail server doesn't answer")), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** A line of the server's, its counted blocks kept apart. */
class Line {
	readonly #pieces: readonly (string | Buffer)[];

	constructor(pieces: readonly (string | Buffer)[]) {
		this.#pieces = pieces;
	}

	get isContinuation(): boolean {
		return this.startsWith("+");
	}

	startsWith(start: string): boolean {
		const [first] = this.#pieces;
		return typeof first === "string" && first.startsWith(start);
	}

	toString(): string {
		return this.#pieces.filter((piece) => typeof piece === "string").join("");
	}

	values(): readonly ImapValue[] {
		const top: ImapValue[] = [];
		const open: ImapValue[][] = [top];
		for (const piece of this.#pieces) {
			if (typeof piece !== "string") {
				open.at(-1)?.push(piece);
				continue;
			}
			// A word may hold brackets with spaces in them: BODY[HEADER.FIELDS (SUBJECT)].
			for (const [token] of piece.matchAll(/\(|\)|"(?:[^"\\]|\\.)*"|(?:[^\s()"[\]]|\[[^\]]*\])+/g)) {
				if (token === "(") {
					const list: ImapValue[] = [];
					open.at(-1)?.push(list);
					open.push(list);
				} else if (token === ")") open.pop();
				else if (token.startsWith('"')) open.at(-1)?.push(token.slice(1, -1).replace(/\\(.)/g, "$1"));
				else open.at(-1)?.push(token === "NIL" ? null : token);
			}
		}
		return top;
	}
}

/** What a socket says, line by line. */
class Answers {
	readonly #socket: Socket;
	readonly #lines: Line[] = [];
	readonly #waiting: { readonly resolve: (line: Line) => void; readonly reject: (error: Error) => void }[] = [];
	#bytes = Buffer.alloc(0);
	#pieces: (string | Buffer)[] = [];
	#block: number | undefined;
	#lost: ImapLost | undefined;

	constructor(socket: Socket) {
		this.#socket = socket;
		socket.on("data", this.#hear);
		socket.on("error", this.#end);
		socket.on("close", this.#end);
	}

	next(): Promise<Line> {
		const line = this.#lines.shift();
		if (line !== undefined) return Promise.resolve(line);
		if (this.#lost !== undefined) return Promise.reject(this.#lost);
		return new Promise((resolve, reject) => {
			this.#waiting.push({ resolve, reject });
		});
	}

	stop(): void {
		this.#socket.off("data", this.#hear);
		this.#socket.off("close", this.#end);
	}

	readonly #hear = (bytes: Buffer): void => {
		this.#bytes = Buffer.concat([this.#bytes, bytes]);
		for (;;) {
			if (this.#block !== undefined) {
				if (this.#bytes.length < this.#block) return;
				this.#pieces.push(this.#take(this.#block));
				this.#block = undefined;
			}
			const end = this.#bytes.indexOf("\r\n");
			if (end < 0) return;
			const text = this.#take(end + 2).toString("utf8", 0, end);
			const announced = /\{(\d+)\}$/.exec(text);
			this.#pieces.push(announced === null ? text : text.slice(0, announced.index));
			if (announced !== null) {
				this.#block = Number(announced[1]);
				continue;
			}
			const line = new Line(this.#pieces);
			this.#pieces = [];
			const first = this.#waiting.shift();
			if (first === undefined) this.#lines.push(line);
			else first.resolve(line);
		}
	};

	#take(length: number): Buffer {
		const taken = this.#bytes.subarray(0, length);
		this.#bytes = this.#bytes.subarray(length);
		return taken;
	}

	readonly #end = (error?: Error | boolean): void => {
		this.#lost ??= new ImapLost(error instanceof Error ? error.message : "the mail server went away");
		for (const { reject } of this.#waiting.splice(0)) reject(this.#lost);
	};
}
