// When a chat is told of what, step by step.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MailUnavailable, SignInEnded } from "../mailbox.ts";
import { afterInbox, afterProblem, lookFrom, startedAt, type Watch, wakeText } from "../watch.ts";

const HOUR = 3_600_000;
const START = 1_000 * HOUR;
const inbox = (...ids: readonly string[]) => ({ arrivals: ids.map((id) => ({ id, receivedAt: START })), heldBack: 0 });
const at = (now: number, known: readonly string[] = []) => ({ now, known: new Set(known), messageId: `at-${now}` });

describe("new email", () => {
	it("GIVEN an inbox with known and new emails WHEN it was read THEN only the new ones are told", () => {
		const watch = afterInbox(startedAt(START), inbox("known", "new", "newer"), at(START + 1, ["known"]));
		assert.deepEqual(watch.message, {
			id: `at-${START + 1}`,
			news: { _tag: "NewEmails", emails: ["new", "newer"], heldBack: 0 },
		});
	});

	it("GIVEN nothing new WHEN the inbox was read THEN nobody is woken", () => {
		assert.equal(afterInbox(startedAt(START), inbox("known"), at(START + 1, ["known"])).message, null);
	});

	it("GIVEN emails the service holds back WHEN their number grows THEN the chat hears of the difference, once", () => {
		const first = afterInbox(startedAt(START), { arrivals: [], heldBack: 1 }, at(START + 1));
		assert.equal(first.message, null);
		const second = afterInbox(first, { arrivals: [], heldBack: 3 }, at(START + 2));
		assert.deepEqual(second.message?.news, { _tag: "NewEmails", emails: [], heldBack: 2 });
		assert.equal(afterInbox(second, { arrivals: [], heldBack: 3 }, at(START + 3)).message, null);
	});
});

describe("how far back a check looks", () => {
	for (const [what, checkedAt, from] of [
		["that just began", START, START],
		["that checked 30 hours after it began", START + 30 * HOUR, START + 7 * HOUR],
		["that checked ten hours after it began", START + 10 * HOUR, START],
	] as const)
		it(`GIVEN a watch ${what} WHEN it checks THEN it looks 23 hours before the last check, never before its start`, () => {
			assert.equal(lookFrom({ ...startedAt(START), checkedAt }), from);
		});
});

describe("a mailbox that can't be checked", () => {
	const signInEnded = new SignInEnded({ reason: "Sign in again." });
	const unreachable = new MailUnavailable({ reason: "Google can't be reached." });

	it("GIVEN a failure WHEN it lasts an hour THEN the chat hears of it once, and no sooner", () => {
		const told: string[] = [];
		let watch: Watch = startedAt(START);
		for (let now = START; now <= START + 3 * HOUR; now += HOUR / 2) {
			watch = afterProblem(watch, unreachable, at(now));
			if (watch.message !== null) told.push(watch.message.id);
		}
		assert.deepEqual(told, [`at-${START + HOUR}`]);
	});

	it("GIVEN a sign-in that ended WHEN the mailbox is checked THEN the chat hears of it at once", () => {
		const watch = afterProblem(startedAt(START), signInEnded, at(START));
		assert.deepEqual(watch.message?.news, { _tag: "Failing", reason: "Sign in again.", since: START });
	});

	it("GIVEN a failure the chat heard of WHEN the sign-in ends too THEN the chat hears that as well, once", () => {
		const told: string[] = [];
		let watch: Watch = startedAt(START);
		for (const [hours, problem] of [
			[0, unreachable],
			[1, unreachable],
			[2, signInEnded],
			[3, signInEnded],
			[4, unreachable],
		] as const) {
			watch = afterProblem(watch, problem, at(START + hours * HOUR));
			if (watch.message?.news._tag === "Failing") told.push(watch.message.news.reason);
		}
		assert.deepEqual(told, ["Google can't be reached.", "Sign in again."]);
	});

	it("GIVEN a failure WHEN a check works again THEN the trouble is over and the last good check counts", () => {
		const failed = afterProblem(startedAt(START), unreachable, at(START + HOUR));
		assert.equal(failed.checkedAt, START);
		const mended = afterInbox(failed, inbox(), at(START + 2 * HOUR));
		assert.deepEqual([mended.trouble, mended.checkedAt], [null, START + 2 * HOUR]);
	});
});

describe("what the agent reads when woken", () => {
	it("GIVEN new emails WHEN it is woken THEN it gets their ids and nothing a stranger wrote", () => {
		const text = wakeText({ _tag: "NewEmails", emails: ["a", "b"], heldBack: 0 }, { id: "acc", name: "Gmail" });
		assert.match(text, /^2 new emails in mailbox "Gmail" \(account acc\).*Their ids: a, b$/s);
	});
});
