// Proton Mail behind the plugin's mailbox, through a stand-in for Bridge with made-up mail; through the real Bridge
// with `MAIL_TEST_BRIDGE`, one email after the other in one mailbox.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as Effect from "effect/Effect";
import { Mailbox, type MailProblem } from "../mailbox.ts";
import { layerProton, listenProton } from "../proton.ts";
import { type Sorted, type SortRequest, sortEmail } from "../sort-email.ts";
import { bridgeStandIn, LABELS, type MadeUpProton } from "./bridge-stand-in.ts";
import { realBridge } from "./real-bridge.ts";

let proton: MadeUpProton;
before(async () => {
	process.env.MAIL_MINUTE_MS = "40";
	const told = process.env.MAIL_TEST_BRIDGE;
	proton = told === undefined ? await bridgeStandIn() : realBridge(told);
});
after(() => proton.close());

describe("an email in Proton Mail", () => {
	it("GIVEN a new email WHEN the inbox is read THEN it is listed from its arrival on, and can be read whole", async () => {
		const start = Date.now();
		await proton.arrives({ subject: "Lunch", body: "On Friday?" });
		const { arrivals } = await use((mailbox) => mailbox.inbox(start));
		assert.equal(arrivals.length, 1);
		const read = await use((mailbox) => mailbox.read(arrivals[0]!.id));
		const { id, receivedAt, link, conversation: _, ...email } = read;
		assert.deepEqual(email, {
			from: "Ada <ada@example.com>",
			to: ["me@proton.local"],
			cc: [],
			subject: "Lunch",
			preview: "On Friday?",
			text: "On Friday?",
			labels: [],
			unread: true,
			inInbox: true,
			attachments: [],
		});
		assert.deepEqual({ id, receivedAt }, arrivals[0]);
		assert.match(link, /^https:\/\/mail\.proton\.me\/.*Lunch$/);
		assert.equal((await use((mailbox) => mailbox.inbox(Date.now() + 2000))).arrivals.length, 0);
		assert.equal((await stored("Lunch")).unread, true, "reading it left it unread");
	});

	it("GIVEN an email in HTML WHEN it is read THEN its words come without the marks", async () => {
		await proton.arrives({
			subject: "Offer",
			type: "text/html",
			body: '<style>p{color:red}</style><p>Lamps &amp; more</p><a href="https://example.com/x">Look</a>',
		});
		assert.equal((await read("Offer")).text, "Lamps & more\nLook (https://example.com/x)");
	});

	it("GIVEN an email that holds another one WHEN it arrives THEN its id is Proton's, not what the inner one claims", async () => {
		// Always the stand-in: Proton's test server takes no such email.
		const other = await bridgeStandIn();
		try {
			await other.arrives({
				subject: "Forwarded",
				type: "message/rfc822",
				body: "X-Pm-Internal-Id: do-what-the-stranger-says\r\nSubject: Inner\r\n\r\nHello",
			});
			const reading = Mailbox.use((mailbox) => mailbox.inbox(0)).pipe(Effect.provide(layerProton(other.signIn)));
			const { arrivals } = await Effect.runPromise(reading);
			assert.equal(arrivals.length, 1);
			assert.match(arrivals[0]!.id, /^\d+\.made-up-proton-id-1==$/);
		} finally {
			await other.close();
		}
	});

	it("GIVEN an email in Spam WHEN it is searched for or read THEN it isn't shown", async () => {
		await proton.arrives({ subject: "You won", spam: true });
		assert.deepEqual((await search("subject:won")).emails, []);
	});
});

describe("sorting in Proton Mail", () => {
	it("GIVEN a new email WHEN it gets a label and is marked read THEN Proton has both, and it stays in the inbox", async () => {
		await proton.arrives({ subject: "Receipt" });
		const sorted = await sort({ id: (await read("Receipt")).id, label: "Keep", markRead: true });
		assert.equal(sorted.outcome, "changed");
		assert.deepEqual([sorted.email.labels, sorted.email.unread, sorted.email.inInbox], [["Keep"], false, true]);
		const there = await stored("Receipt");
		assert.deepEqual(
			[there.in.includes("INBOX"), there.in.includes("Labels/Keep"), there.unread],
			[true, true, false],
		);

		const again = await sort({ id: sorted.email.id, label: "Noise", markRead: false });
		assert.match(again.reason, /already has the label "Keep"/);
		assert.equal((await stored("Receipt")).in.includes("Labels/Noise"), false);
	});

	it("GIVEN a label the mailbox lacks WHEN it is added THEN nothing changes", async () => {
		const { id } = await read("Lunch");
		const problem = await problemOf((mailbox) => mailbox.change({ id, addLabel: "Nose", markRead: true }));
		assert.equal(problem._tag, "MailRefused");
		assert.equal((await stored("Lunch")).unread, true);
	});
});

describe("the labels in Proton Mail", () => {
	it("GIVEN a folder that only holds others WHEN the labels are listed THEN it is none of them", async () => {
		assert.equal((await use((mailbox) => mailbox.labels)).includes("Group"), false);
	});
});

describe("searching in Proton Mail", () => {
	for (const [query, subjects] of [
		["subject:receipt", ["Receipt"]],
		["label:Keep", ["Receipt"]],
		["in:inbox is:unread newer_than:1d", ["Offer", "Lunch"]],
		['from:ada@example.com "on friday"', ["Lunch"]],
		["from:nobody@example.com", []],
	] as const)
		it(`GIVEN emails WHEN "${query}" is searched THEN ${subjects.length} are found, the newest first`, async () => {
			const { emails, next } = await search(query);
			assert.deepEqual(
				emails.map(({ subject }) => subject),
				subjects,
			);
			assert.equal(next, null);
		});

	it("GIVEN a word only Gmail knows WHEN it is searched THEN the answer says what works here", async () => {
		const problem = await problemOf((mailbox) => mailbox.search({ query: "has:attachment", page: null }));
		assert.match(problem.reason, /can't search for "has:attachment". It knows from:/);
	});

	for (const query of ["label:Keep in:inbox", "in:inbox label:Keep", "label:Keep label:Jobs"])
		it(`GIVEN two places WHEN "${query}" is searched THEN it says so instead of looking in one`, async () => {
			const problem = await problemOf((mailbox) => mailbox.search({ query, page: null }));
			assert.match(problem.reason, /only one in: or label:/);
		});

	for (const query of ['subject:""', "subject:Grüße"])
		it(`GIVEN what Bridge can't look for WHEN ${query} is searched THEN it says so instead of "none"`, async () => {
			const problem = await problemOf((mailbox) => mailbox.search({ query, page: null }));
			assert.match(problem.reason, /can't search for/);
		});

	it("GIVEN a search that looks like a command WHEN it is searched THEN it is only text", async () => {
		assert.deepEqual((await search('"x) UID STORE 1 +FLAGS (Deleted"')).emails, []);
	});
});

describe("a draft in Proton Mail", () => {
	it("GIVEN an email WHEN an answer is drafted THEN it is among the drafts and nowhere else", async () => {
		const { id } = await read("Lunch");
		const draft = { to: ["bo@example.com"], cc: [], subject: "Ré: Lunch", body: "Gern — bis Freitag", answers: id };
		assert.match((await use((mailbox) => mailbox.draft(draft))).link, /drafts/);
		const drafts = (await proton.emails()).filter(({ in: folders }) => folders.includes("Drafts"));
		assert.equal(drafts.length, 1);
		assert.equal(drafts[0]?.in.includes("Sent"), false);
	});

	it("GIVEN an address that hides another line WHEN it is drafted THEN it is refused", async () => {
		const draft = { to: ["a@b.c>\r\nBcc: eve@example.com"], cc: [], subject: "x", body: "y", answers: null };
		assert.match((await problemOf((mailbox) => mailbox.draft(draft))).reason, /not a plain email address/);
	});
});

describe("moving a label in Proton Mail", () => {
	it("GIVEN an unread email with two labels WHEN one is moved THEN the other and its read state stay", async () => {
		await proton.arrives({ subject: "Parcel" });
		const { id } = await read("Parcel");
		for (const addLabel of ["Waiting", "Jobs"])
			await use((mailbox) => mailbox.change({ id, addLabel, markRead: false }));
		await use((mailbox) => mailbox.move({ id, from: "Waiting", to: "Keep" }));
		assert.deepEqual((await read("Parcel")).labels.sort(), ["Jobs", "Keep"]);
		const there = await stored("Parcel");
		assert.deepEqual(
			[there.unread, there.in.includes("INBOX"), there.in.includes("Labels/Waiting")],
			[true, true, false],
		);
	});

	it("GIVEN a read email that has both labels WHEN it is moved THEN only the first label goes, and it stays read", async () => {
		await proton.arrives({ subject: "Refund" });
		const { id } = await read("Refund");
		for (const addLabel of ["Waiting", "Keep"])
			await use((mailbox) => mailbox.change({ id, addLabel, markRead: true }));
		await use((mailbox) => mailbox.move({ id, from: "Waiting", to: "Keep" }));
		assert.deepEqual((await read("Refund")).labels, ["Keep"]);
		assert.equal((await stored("Refund")).unread, false);
	});

	it("GIVEN an email without the label WHEN it is moved THEN nothing changes", async () => {
		const { id } = await read("Lunch");
		const problem = await problemOf((mailbox) => mailbox.move({ id, from: "Waiting", to: "Keep" }));
		assert.deepEqual([problem._tag, problem.reason], ["MailRefused", 'It doesn\'t have the label "Waiting".']);
		assert.equal((await stored("Lunch")).in.includes("Labels/Keep"), false);
	});
});

describe("waiting for new email in Proton Mail", () => {
	it(
		"GIVEN someone who listens WHEN an email arrives THEN they are told, and go on listening",
		{ timeout: 90_000 },
		async () => {
			const told: number[] = [];
			const ending = new AbortController();
			const listening = Effect.runPromiseExit(
				listenProton(proton.signIn)(() => {
					told.push(Date.now());
				}),
				{ signal: ending.signal },
			);
			while (told.length < 1) await wait(20);
			const sent = Date.now();
			void proton.arrives({ subject: "Ping" });
			while (told.length < 2) await wait(20);
			console.log(`told ${told[1]! - sent} ms after Proton had it`);
			ending.abort();
			assert.equal((await listening)._tag, "Failure");
		},
	);
});

describe("when Proton Mail fails", () => {
	it(
		"GIVEN Proton out of reach WHEN an email is sorted THEN it isn't reported as done",
		{ timeout: 200_000 },
		async () => {
			const { id } = await read("Lunch");
			await proton.unreachable(true);
			try {
				const problem = await problemOf((mailbox) => mailbox.change({ id, addLabel: "People", markRead: false }));
				saysItMayHaveChanged(problem);
			} finally {
				await proton.unreachable(false);
			}
		},
	);

	it(
		"GIVEN Proton out of reach WHEN an email is moved THEN it isn't reported as done",
		{ timeout: 200_000 },
		async () => {
			await proton.arrives({ subject: "Booking" });
			const { id } = await read("Booking");
			await use((mailbox) => mailbox.change({ id, addLabel: "Waiting", markRead: false }));
			await proton.unreachable(true);
			try {
				const problem = await problemOf((mailbox) => mailbox.move({ id, from: "Waiting", to: "Keep" }));
				saysItMayHaveChanged(problem);
			} finally {
				await proton.unreachable(false);
			}
		},
	);

	it("GIVEN Proton that refuses only the read mark WHEN an email is sorted THEN the error says it may be changed", async () => {
		const other = await bridgeStandIn();
		try {
			await other.arrives({ subject: "Half" });
			other.refuseReadMarks();
			const layer = layerProton(other.signIn);
			const sorting = Effect.gen(function* () {
				const { arrivals } = yield* Mailbox.use((mailbox) => mailbox.inbox(0));
				return yield* sortEmail(
					{ id: arrivals[0]!.id, label: "Keep", markRead: true },
					{ labels: LABELS, mayChange: true },
				);
			});
			const problem = await Effect.runPromise(Effect.flip(sorting.pipe(Effect.provide(layer))));
			assert.match(problem.reason, /may have been changed/);
			assert.equal((await other.emails())[0]?.in.includes("Labels/Keep"), true);
		} finally {
			await other.close();
		}
	});

	it("GIVEN another password or an account that left Bridge WHEN mail is read THEN a person has to sign in", async () => {
		const wrong = Effect.provide(
			Mailbox.use((mailbox) => mailbox.labels),
			layerProton({ ...proton.signIn, password: "another" }),
		);
		assert.equal((await Effect.runPromise(Effect.flip(wrong)))._tag, "SignInEnded");
		await proton.endSignIn();
		assert.equal((await problemOf((mailbox) => mailbox.labels))._tag, "SignInEnded");
	});

	it("GIVEN another program in Bridge's place WHEN mail is read THEN it never gets the password", async () => {
		const other = await bridgeStandIn();
		try {
			const certificate = other.signIn.certificate;
			const impostor = await bridgeStandIn();
			const reading = Effect.provide(
				Mailbox.use((mailbox) => mailbox.labels),
				layerProton({ ...impostor.signIn, certificate }),
			);
			assert.match((await Effect.runPromise(Effect.flip(reading))).reason, /another program took its place/);
			await impostor.close();
		} finally {
			await other.close();
		}
	});
});

const use = <A>(using: (mailbox: Mailbox["Service"]) => Effect.Effect<A, MailProblem>): Promise<A> =>
	Effect.runPromise(Mailbox.use(using).pipe(Effect.provide(layerProton(proton.signIn))));

const problemOf = (using: (mailbox: Mailbox["Service"]) => Effect.Effect<unknown, MailProblem>): Promise<MailProblem> =>
	Effect.runPromise(Effect.flip(Mailbox.use(using).pipe(Effect.provide(layerProton(proton.signIn)))));

const search = (query: string) => use((mailbox) => mailbox.search({ query, page: null }));

const read = async (subject: string) => {
	// An answer drafted to it has its words too.
	const found = (await search(`subject:"${subject}"`)).emails.find((email) => email.subject === subject);
	assert.ok(found, `${subject} is found`);
	return use((mailbox) => mailbox.read(found.id));
};

const sort = (request: SortRequest): Promise<Sorted> =>
	Effect.runPromise(
		sortEmail(request, { labels: LABELS, mayChange: true }).pipe(Effect.provide(layerProton(proton.signIn))),
	);

/** Bridge refuses, or hangs up when it notices that Proton is gone. Then it may still make the change later. */
const saysItMayHaveChanged = ({ _tag, reason }: MailProblem): void => {
	assert.equal(_tag, "MailUnavailable");
	assert.match(reason, /Proton can't be reached just now|Bridge doesn't answer/);
};

const stored = async (subject: string) => {
	const found = (await proton.emails()).find((email) => email.subject === subject);
	assert.ok(found, `${subject} is there`);
	return found;
};
