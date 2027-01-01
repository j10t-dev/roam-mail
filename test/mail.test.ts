// A mail account's life in a real Roam, with a made-up Google and agents that follow a script. The plugin's minute is
// 40 ms here, so a mailbox is checked every 200 ms.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, type SessionId, until } from "@earendil-works/pi-roam/v1";
import {
	callAnswer,
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { AccountId, AccountView } from "../contract.ts";
import { bridgeStandIn } from "./bridge-stand-in.ts";
import { GmailStandIn, LABELS } from "./gmail-stand-in.ts";
import {
	agentsAnswer,
	atSettings,
	newAccount,
	newChat,
	PLUGIN,
	piOf,
	placeOf,
	say,
	signIn,
	signInToProton,
	toldIn,
	toolCall,
	vaultReady,
	type World,
} from "./world.ts";

const MINUTE = 40;
/** Long enough for several checks. */
const A_WHILE = 25 * MINUTE;

let world: World;
let google: GmailStandIn;
beforeEach(async () => {
	process.env.MAIL_MINUTE_MS = `${MINUTE}`;
	google = new GmailStandIn();
	google.install();
	const t = await testServer({ plugins: [PLUGIN, TEST_MODEL_PROVIDER] }, context);
	await vaultReady(t);
	world = { t, owner: await machineOwner(t, context), pi: await piOf(t), google };
});
afterEach(async () => {
	const { errors } = world.t;
	await world.t.close(context);
	google.uninstall();
	delete process.env.MAIL_MINUTE_MS;
	assert.deepEqual(errors, []);
});

describe("signing in", () => {
	it("GIVEN a new account WHEN a person signs in THEN it is connected, and the client file is asked for once", async () => {
		const at = { place: world.pi, account: await newAccount(world, world.pi) };
		assert.deepEqual(await signIn(world, at), { asked: ["secret", "manual_code"], failure: null });
		assert.equal((await viewOf(at, ({ signedIn }) => signedIn)).mayChange, false);
		assert.deepEqual(await signIn(world, at), { asked: ["manual_code"], failure: null });
	});

	for (const [what, prepare, file, words] of [
		["that isn't a client file", () => {}, "hello", /isn't the text of a client file/],
		[
			"and a box left unticked at Google",
			() => {
				google.granted = "https://www.googleapis.com/auth/gmail.readonly";
			},
			undefined,
			/tick every box/,
		],
	] as const)
		it(`GIVEN a paste ${what} WHEN a person signs in THEN it fails in words they can act on`, async () => {
			prepare();
			const at = { place: world.pi, account: await newAccount(world, world.pi) };
			assert.match((await signIn(world, at, file)).failure ?? "", words);
			assert.equal((await viewOf(at, () => true)).signedIn, false);
		});
});

describe("an agent with a mailbox", () => {
	it("GIVEN an account above its chat WHEN the agent asks for accounts THEN it gets the id and what it may do", async () => {
		const at = await connected();
		await agentsAnswer(world, [toolCall("accounts", {}), "One."]);
		const said = (await say(world, await newChat(world, "Mail"), "Which accounts?")).replaceAll("\\", "");
		const state = { signedIn: true, labels: LABELS, mayChange: false, watching: null, service: "gmail" };
		assert.ok(said.includes(JSON.stringify({ accounts: [{ account: at.account, name: "Gmail", state }] })), said);
	});

	it("GIVEN a trial WHEN the agent sorts an email THEN nothing changes until a person allows it", async () => {
		const at = await connected();
		google.arrives({ id: "one" });
		const sort = toolCall("sort", { account: at.account, email: "one", label: "Noise", markRead: true });
		await agentsAnswer(world, [sort, "Seen.", sort, "Done."]);
		const chat = await newChat(world, "Mail");
		assert.match(await say(world, chat, "Sort it"), /would change/);
		assert.deepEqual(google.emails[0]?.labelIds, ["INBOX", "UNREAD"]);

		await atSettings(world, at, (edit, ctx) => edit.setMayChange({ mayChange: true }, ctx));
		assert.match(await say(world, chat, "Sort it now"), /\\"changed\\"/);
		assert.deepEqual(google.emails[0]?.labelIds, ["INBOX", "Label_6"]);
	});

	it("GIVEN two sorts at once WHEN each gives another label THEN the email gets one of them", async () => {
		const at = await connected();
		await atSettings(world, at, (edit, ctx) => edit.setMayChange({ mayChange: true }, ctx));
		google.arrives({ id: "one" });
		const both = ["Keep", "Noise"].map(
			(label) => `tools.j10t__mail__account__sort(${JSON.stringify({ account: at.account, email: "one", label })})`,
		);
		await agentsAnswer(world, [
			callAnswer("codemode", {
				code: `return (await Promise.all([${both.join(", ")}])).map((each) => each.outcome);`,
			}),
			"Done.",
		]);
		const said = await say(world, await newChat(world, "Mail"), "Sort it twice");
		assert.match(said, /\\"changed\\"/);
		assert.match(said, /\\"unchanged\\"/);
		assert.equal(google.emails[0]?.labelIds.filter((label) => label.startsWith("Label_")).length, 1);
	});

	it("GIVEN a place without an account WHEN an agent works there THEN it is offered no mail tools", async () => {
		await agentsAnswer(world, ["Hello."]);
		await newAccount(world, placeOf(await newChat(world, "Mail")));
		assert.equal((await say(world, await newChat(world, "Elsewhere"), "Hi")).includes("j10t__mail"), false);
	});

	it("GIVEN an account in one chat WHEN an agent with another account uses it THEN it is refused", async () => {
		await agentsAnswer(world, []);
		const place = placeOf(await newChat(world, "Mail"));
		const account = await newAccount(world, place);
		await signIn(world, { place, account });
		google.arrives({ id: "one", text: "A secret plan" });
		await agentsAnswer(world, [toolCall("read", { account, email: "one" }), "I can't."]);
		const elsewhere = await newChat(world, "Elsewhere");
		await newAccount(world, placeOf(elsewhere));
		const said = await say(world, elsewhere, "Read my mail");
		assert.match(said, /j10t__mail__account/);
		assert.equal(said.includes("A secret plan"), false);
		assert.equal(google.calls.includes("get_message"), false);
	});

	it("GIVEN labels the mailbox lacks WHEN a person allows them THEN they are refused by name", async () => {
		const at = await connected();
		await assert.rejects(
			atSettings(world, at, (edit, ctx) => edit.setLabels({ labels: ["Noise", "Nose"] }, ctx)),
			/Nose/,
		);
		assert.deepEqual((await viewOf(at, () => true)).labels, LABELS);
	});
});

describe("a watched mailbox", () => {
	it("GIVEN a chat that watches WHEN emails arrive THEN it is woken for those alone, each once", async () => {
		google.arrives({ id: "before", receivedAt: Date.now() - 1000 });
		const { chat } = await watching(["Told.", "Told again."]);
		await wait(A_WHILE);
		assert.deepEqual(await toldIn(world, chat, 0), []);

		google.arrives({ id: "first" });
		const [first] = await toldIn(world, chat, 1);
		assert.match(first ?? "", /1 new email in mailbox \\"Gmail\\".*Their ids: first/);

		await wait(A_WHILE);
		google.arrives({ id: "second" });
		const all = await toldIn(world, chat, 2);
		assert.equal(all.length, 2);
		assert.match(all[1] ?? "", /Their ids: second/);
	});

	it("GIVEN a sign-in Google ended WHEN a person signs in again THEN the chat hears of both, and of the mail between", async () => {
		const { chat, at } = await watching(["Oh no.", "Told."]);
		google.signInEnded = true;
		const [trouble] = await toldIn(world, chat, 1);
		assert.match(trouble ?? "", /can't be checked since.*new sign-in/);
		google.arrives({ id: "meanwhile" });
		await wait(A_WHILE);

		google.signInEnded = false;
		await signIn(world, at);
		const all = await toldIn(world, chat, 2);
		assert.equal(all.length, 2);
		assert.match(all[1] ?? "", /Their ids: meanwhile/);
		assert.equal((await viewOf(at, ({ watching }) => watching?.trouble === null)).signedIn, true);
	});

	it("GIVEN a chat that watches WHEN a person stops it THEN nothing wakes it", async () => {
		const { chat, at } = await watching([]);
		await atSettings(world, at, (edit, ctx) => edit.unwatch({}, ctx));
		google.arrives({ id: "late" });
		await wait(A_WHILE);
		assert.deepEqual(await toldIn(world, chat, 0), []);
	});
});

describe("a second mailbox, in Proton Mail", () => {
	let proton: Awaited<ReturnType<typeof bridgeStandIn>>;
	beforeEach(async () => {
		proton = await bridgeStandIn();
		process.env.MAIL_BRIDGE_PORT = String(proton.signIn.port);
	});
	afterEach(async () => {
		await proton.close();
		delete process.env.MAIL_BRIDGE_PORT;
	});

	it("GIVEN a chat that watches both WHEN email arrives in each THEN it is told of each, and sorts by the same rules", async () => {
		const gmail = await connected();
		const at = { place: world.pi, account: await newAccount(world, world.pi, "Proton") };
		assert.deepEqual(await signInToProton(world, at, proton.signIn), { failure: null });
		await atSettings(world, at, (edit, ctx) => edit.setLabels({ labels: LABELS }, ctx));
		assert.deepEqual(
			[(await viewOf(gmail, () => true)).service, (await viewOf(at, () => true)).service],
			["gmail", "proton"],
		);

		const watchBoth = [gmail, at].map(
			({ account }) => `await tools.j10t__mail__account__watch({ account: "${account}" });`,
		);
		const sortFirst =
			`const a = { account: "${at.account}" }; const { emails: [e] } = await tools.j10t__mail__account__search({ ...a, query: "in:inbox" }); ` +
			'return await tools.j10t__mail__account__sort({ ...a, email: e.id, label: "Keep", markRead: true });';
		await agentsAnswer(world, [
			callAnswer("codemode", { code: watchBoth.join(" ") }),
			"I watch both.",
			"Told.",
			"Told again.",
			callAnswer("codemode", { code: sortFirst }),
			"A trial.",
			callAnswer("codemode", { code: sortFirst }),
			"Done.",
		]);
		const chat = await newChat(world, "Mail");
		await say(world, chat, "Watch my mail");
		await proton.arrives({ subject: "Receipt" });
		assert.match(
			(await toldIn(world, chat, 1))[0] ?? "",
			/1 new email in mailbox \\"Proton\\".*made-up-proton-id-1==/,
		);
		google.arrives({ id: "first" });
		assert.match((await toldIn(world, chat, 2))[1] ?? "", /1 new email in mailbox \\"Gmail\\".*Their ids: first/);

		assert.match(await say(world, chat, "Sort it"), /would change/);
		assert.deepEqual((await proton.emails())[0]?.in, ["All Mail", "INBOX"]);
		await atSettings(world, at, (edit, ctx) => edit.setMayChange({ mayChange: true }, ctx));
		assert.match(await say(world, chat, "Sort it now"), /\\"changed\\"/);
		const [receipt] = await proton.emails();
		assert.deepEqual(receipt, { subject: "Receipt", unread: false, in: ["All Mail", "INBOX", "Labels/Keep"] });
	});

	it("GIVEN an email from the very second the watch began WHEN the mailbox is checked again THEN it is told once", async () => {
		const at = { place: world.pi, account: await newAccount(world, world.pi, "Proton") };
		await signInToProton(world, at, proton.signIn);
		await agentsAnswer(world, [toolCall("watch", { account: at.account }), "I watch it.", ...Array(9).fill("Told.")]);
		const chat = await newChat(world, "Mail");
		const before = Date.now();
		await say(world, chat, "Watch my mail");
		// One of these seconds is the one in which the watch began.
		for (let at = Math.floor(before / 1000) * 1000; at <= Date.now(); at += 1000)
			await proton.arrives({ subject: `At ${at}`, receivedAt: at });
		await toldIn(world, chat, 1);
		await wait(A_WHILE);
		const ids = (await toldIn(world, chat, 1)).flatMap((message) => message.match(/made-up-proton-id-\d+/g) ?? []);
		assert.ok(ids.length > 0);
		assert.deepEqual(ids, [...new Set(ids)]);
	});

	describe("and checks that are minutes apart", () => {
		beforeEach(() => {
			process.env.MAIL_MINUTE_MS = "4000";
		});

		it("GIVEN a chat that watches WHEN email arrives THEN it is told at once, also after a lost connection, and once", async () => {
			const at = { place: world.pi, account: await newAccount(world, world.pi, "Proton") };
			await signInToProton(world, at, proton.signIn);
			await agentsAnswer(world, [
				toolCall("watch", { account: at.account }),
				"I watch it.",
				...Array(8).fill("Told."),
			]);
			const chat = await newChat(world, "Mail");
			await say(world, chat, "Watch my mail");
			await becomes(() => proton.listeners() === 1);

			const start = Date.now();
			await proton.arrives({ subject: "First" });
			assert.match((await toldIn(world, chat, 1))[0] ?? "", /Their ids: \d+\.made-up-proton-id-1==/);
			assert.ok(Date.now() - start < 3000, "long before the next check");

			proton.breakConnections();
			await becomes(() => proton.listeners() === 0);
			await proton.arrives({ subject: "While nobody listened" });
			await becomes(() => proton.listeners() === 1);
			assert.equal((await toldIn(world, chat, 2)).length, 2);

			await Promise.all(Array.from({ length: 5 }, (_, n) => proton.arrives({ subject: `One of many ${n}` })));
			const idsTold = async () =>
				(await toldIn(world, chat, 3)).flatMap((text) => text.match(/\d+\.made-up-proton-id-\d+==/g) ?? []);
			while ((await idsTold()).length < 7) await wait(50);
			await wait(500);
			assert.equal((await idsTold()).length, 7, "each once");
			assert.equal(new Set(await idsTold()).size, 7);

			await atSettings(world, at, (edit, ctx) => edit.unwatch({}, ctx));
			await becomes(() => proton.listeners() === 0);
		});
	});

	it("GIVEN a wrong password WHEN a person connects it THEN it says so, and nothing is kept", async () => {
		const at = { place: world.pi, account: await newAccount(world, world.pi, "Proton") };
		const { failure } = await signInToProton(world, at, { ...proton.signIn, password: "another" });
		assert.match(failure ?? "", /Bridge doesn't take these/);
		assert.equal((await viewOf(at, () => true)).signedIn, false);
	});
});

type At = { readonly place: typeof world.pi; readonly account: AccountId };

const connected = async (): Promise<At> => {
	const at = { place: world.pi, account: await newAccount(world, world.pi) };
	await signIn(world, at);
	await atSettings(world, at, (edit, ctx) => edit.setLabels({ labels: LABELS }, ctx));
	return at;
};

/** A chat whose agent watches a connected mailbox, then gives `answers` in turn. */
const watching = async (answers: readonly string[]): Promise<{ readonly chat: SessionId; readonly at: At }> => {
	const at = await connected();
	await agentsAnswer(world, [toolCall("watch", { account: at.account }), "I watch it.", ...answers]);
	const chat = await newChat(world, "Mail");
	await say(world, chat, "Watch my mail");
	return { chat, at };
};

const becomes = async (isSo: () => boolean): Promise<void> => {
	while (!isSo()) await wait(20);
};

const viewOf = (at: At, test: (view: AccountView) => boolean): Promise<AccountView> =>
	atSettings(world, at, (edit, ctx) => until(edit.view, test, within("the account", ctx)));
