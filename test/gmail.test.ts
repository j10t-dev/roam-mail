// Gmail behind the plugin's mailbox, against a stand-in for Google's server with made-up mail.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import * as Effect from "effect/Effect";
import { Mailbox, type MailProblem } from "../mailbox.ts";
import { GmailStandIn } from "./gmail-stand-in.ts";
import { inMailbox } from "./in-mailbox.ts";

let google: GmailStandIn;
beforeEach(() => {
	google = new GmailStandIn();
	google.install();
});
afterEach(() => google.uninstall());

const HOUR = 3_600_000;

describe("the inbox", () => {
	it("GIVEN emails on several pages WHEN it is read THEN each arrival since then is listed, oldest first", async () => {
		const now = Date.now();
		google.arrives({ id: "late", receivedAt: now - 1 });
		google.arrives({ id: "early", receivedAt: now - HOUR });
		google.arrives({ id: "old", receivedAt: now - 9 * HOUR });
		google.arrives({ id: "sent", threadId: "late", receivedAt: now, labelIds: ["SENT"] });
		const inbox = await use((mailbox) => mailbox.inbox(now - 2 * HOUR));
		assert.deepEqual(inbox, {
			arrivals: [
				{ id: "early", receivedAt: now - HOUR },
				{ id: "late", receivedAt: now - 1 },
			],
			heldBack: 0,
		});
	});

	it("GIVEN a conversation longer than a search shows WHEN it is read THEN its newest email is listed too", async () => {
		for (let at = 1; at <= 7; at++) google.arrives({ id: `reply-${at}`, threadId: "long", receivedAt: 1000 * at });
		const { arrivals } = await use((mailbox) => mailbox.inbox(6000));
		assert.deepEqual(
			arrivals.map(({ id }) => id),
			["reply-6", "reply-7"],
		);
	});

	it("GIVEN emails Google holds back WHEN it is read THEN it says how many", async () => {
		google.heldBack = 2;
		assert.deepEqual(await use((mailbox) => mailbox.inbox(0)), { arrivals: [], heldBack: 2 });
	});
});

describe("a search", () => {
	it("GIVEN a conversation longer than Google shows WHEN it is found THEN all its emails are answered", async () => {
		for (let at = 1; at <= 7; at++) google.arrives({ id: `reply-${at}`, threadId: "long", receivedAt: 1000 * at });
		const { emails, next } = await use((mailbox) => mailbox.search({ query: "lunch", page: null }));
		assert.equal(emails.length, 7);
		assert.equal(next, null);
	});
});

describe("an email", () => {
	it("GIVEN an email with a label WHEN it is read THEN labels have their names, and Gmail's own marks are told apart", async () => {
		google.arrives({ id: "one", receivedAt: 5, labelIds: ["INBOX", "UNREAD", "Label_3"], text: "Lunch on Friday?" });
		assert.deepEqual(await use((mailbox) => mailbox.read("one")), {
			id: "one",
			conversation: "one",
			from: "Ada <ada@example.com>",
			subject: "Subject of one",
			preview: "Lunch on Friday?",
			receivedAt: 5,
			labels: ["People"],
			unread: true,
			inInbox: true,
			link: "https://mail.google.com/mail/#all/one",
			to: ["me@example.com"],
			cc: [],
			text: "Lunch on Friday?",
			attachments: [],
		});
	});

	it("GIVEN no such email WHEN it is read THEN Google's refusal is passed on", async () => {
		const problem = await problemOf((mailbox) => mailbox.read("gone"));
		assert.equal(problem._tag, "MailRefused");
		assert.match(problem.reason, /Message not found/);
	});

	it("GIVEN a label the mailbox lacks WHEN it is added THEN nothing changes", async () => {
		google.arrives({ id: "one" });
		const problem = await problemOf((mailbox) => mailbox.change({ id: "one", addLabel: "Nose", markRead: true }));
		assert.equal(problem._tag, "MailRefused");
		assert.deepEqual(google.emails[0]?.labelIds, ["INBOX", "UNREAD"]);
	});
});

describe("when Google fails", () => {
	it("GIVEN a short failure WHEN an email is read THEN it is asked again", async () => {
		google.arrives({ id: "one" });
		google.failing = { times: 2, status: 503 };
		assert.equal((await use((mailbox) => mailbox.read("one"))).id, "one");
	});

	it("GIVEN a failure WHEN a draft is saved THEN it isn't tried twice, so no second draft appears", async () => {
		google.failing = { times: 1, status: 503 };
		const draft = { to: ["bo@example.com"], cc: [], subject: "Hi", body: "Hello", answers: null };
		assert.equal((await problemOf((mailbox) => mailbox.draft(draft)))._tag, "MailUnavailable");
		assert.deepEqual(google.calls, ["create_draft"]);
	});

	it("GIVEN a sign-in that can't be renewed just now WHEN mail is read THEN nobody has to sign in again", async () => {
		const reading = problemOf((mailbox) =>
			Effect.andThen(
				Effect.sync(() => {
					google.tokensRunOut();
					google.renewalFails = true;
				}),
				mailbox.read("one"),
			),
		);
		assert.equal((await reading)._tag, "MailUnavailable");
	});

	it("GIVEN a sign-in Google ended WHEN mail is read THEN the person has to sign in again", async () => {
		google.signInEnded = true;
		assert.equal((await problemOf((mailbox) => mailbox.read("one")))._tag, "SignInEnded");
	});
});

const use = <A>(using: (mailbox: Mailbox["Service"]) => Effect.Effect<A, MailProblem>): Promise<A> =>
	inMailbox(google, Mailbox.use(using));

const problemOf = (using: (mailbox: Mailbox["Service"]) => Effect.Effect<unknown, MailProblem>): Promise<MailProblem> =>
	inMailbox(google, Effect.flip(Mailbox.use(using)) as Effect.Effect<MailProblem, never, Mailbox>);
