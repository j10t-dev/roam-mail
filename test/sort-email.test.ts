// The rules for sorting an email, against the stand-in for Google.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type Sorted, type SortRequest, type SortRules, sortEmail } from "../sort-email.ts";
import { GmailStandIn, LABELS } from "./gmail-stand-in.ts";
import { inMailbox } from "./in-mailbox.ts";

let google: GmailStandIn;
beforeEach(() => {
	google = new GmailStandIn();
	google.install();
});
afterEach(() => google.uninstall());

const NOISE = "Label_6";

describe("sorting an email", () => {
	it("GIVEN a new email WHEN it gets a label and is marked read THEN both are done and read back", async () => {
		arrivesWith("INBOX", "UNREAD");
		const { outcome, email } = await sort({ label: "Noise", markRead: true });
		assert.equal(outcome, "changed");
		assert.deepEqual([email.labels, email.unread, email.inInbox], [["Noise"], false, true]);
		assert.deepEqual(labelIds(), ["INBOX", NOISE]);
	});

	it("GIVEN an email to leave unread WHEN it only gets a label THEN it stays unread", async () => {
		arrivesWith("INBOX", "UNREAD");
		assert.equal((await sort({ label: "Needs me", markRead: false })).email.unread, true);
	});

	for (const [what, labels, request, reason] of [
		[
			"has another of the labels",
			["INBOX", "UNREAD", NOISE],
			{ label: "Keep", markRead: true },
			/already has.*Noise/,
		],
		["is not in the inbox", ["UNREAD"], { label: "Keep", markRead: true }, /not in the inbox/],
		["would get a label nobody allowed", ["INBOX"], { label: "Secret", markRead: false }, /not one of the labels/],
		["has that label and is read", ["INBOX", NOISE], { label: "Noise", markRead: true }, /that way already/],
	] as const)
		it(`GIVEN an email that ${what} WHEN it is sorted THEN nothing changes and the answer says why`, async () => {
			arrivesWith(...labels);
			const sorted = await sort(request);
			assert.equal(sorted.outcome, "unchanged");
			assert.match(sorted.reason, reason);
			assert.deepEqual(labelIds(), labels);
			assert.equal(google.calls.includes("update_message_labels"), false);
		});

	it("GIVEN a trial WHEN an email is sorted THEN the answer says what would happen and nothing does", async () => {
		arrivesWith("INBOX", "UNREAD");
		const sorted = await sort({ label: "Keep", markRead: true }, { labels: LABELS, mayChange: false });
		assert.equal(sorted.outcome, "would change");
		assert.deepEqual(labelIds(), ["INBOX", "UNREAD"]);
	});

	it("GIVEN a label the person renamed since WHEN an email is sorted in a trial THEN the answer says so already", async () => {
		arrivesWith("INBOX", "UNREAD");
		google.labels.set("Label_4", "Archive me");
		const sorted = await sort({ label: "Keep", markRead: true }, { labels: LABELS, mayChange: false });
		assert.equal(sorted.outcome, "unchanged");
		assert.match(sorted.reason, /no longer has a label called "Keep"/);
	});

	it("GIVEN a service that forgets the change WHEN an email is sorted THEN it isn't reported as done", async () => {
		arrivesWith("INBOX", "UNREAD");
		google.forgetful = true;
		assert.equal((await sort({ label: "Keep", markRead: true })).outcome, "unclear");
	});

	it("GIVEN a service that is gone after the change WHEN an email is sorted THEN the error says it may be changed", async () => {
		arrivesWith("INBOX", "UNREAD");
		google.failing = { times: 9, status: 503, tool: "update_message_labels" };
		await assert.rejects(sort({ label: "Keep", markRead: true }), ({ reason }: { readonly reason: string }) =>
			reason.includes("may have been changed"),
		);
	});
});

const arrivesWith = (...labels: readonly string[]): void => {
	google.arrives({ id: "one", labelIds: [...labels] });
};

const labelIds = (): readonly string[] => google.emails[0]?.labelIds ?? [];

const sort = (
	request: Omit<SortRequest, "id">,
	rules: SortRules = { labels: LABELS, mayChange: true },
): Promise<Sorted> => inMailbox(google, sortEmail({ id: "one", ...request }, rules));
