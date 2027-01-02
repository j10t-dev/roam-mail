// A mail account's settings in a real browser: a person signs in, says what agents may do and stops a watch. One page
// serves all cases, each with an account of its own. It leaves pictures in `PI_ROAM_SHOTS`, or the temporary folder.

import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type OpenedPage, openPage, owner, TEST_MODEL_PROVIDER, within } from "@earendil-works/pi-roam/v1/testing";
import type { AccountId } from "../contract.ts";
import { CLIENT_FILE, GmailStandIn, LABELS } from "./gmail-stand-in.ts";
import {
	agentsAnswer,
	atSettings,
	newAccount,
	newChat,
	PLUGIN,
	piOf,
	removeAccount,
	say,
	signIn,
	toolCall,
	vaultReady,
	type World,
} from "./world.ts";

const SHOTS = process.env.PI_ROAM_SHOTS ?? tmpdir();
const DESKTOP = { width: 1100, height: 900, phone: false };
const PHONE = { width: 390, height: 844, phone: true };
/** Tall enough for a whole page of settings in one picture. */
const tall = (viewport: typeof DESKTOP, height: number) => ({ ...viewport, height });

const google = new GmailStandIn();
let page: OpenedPage;
let world: World;
const made: AccountId[] = [];
before(async () => {
	google.install();
	page = await openPage({ plugins: [PLUGIN, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
	await vaultReady(page.server);
	world = { t: page.server, owner: page.as, pi: await piOf(page.server), google };
	await page.browser.colorScheme("light");
});
afterEach(async () => {
	await page.browser.leave();
	await page.browser.size(DESKTOP);
	for (const account of made.splice(0)) await removeAccount(world, { place: world.pi, account });
	google.labels.clear();
	for (const [at, name] of LABELS.entries()) google.labels.set(`Label_${at + 1}`, name);
	google.failing = { times: 0, status: 503 };
	assert.deepEqual(page.browser.errors.splice(0), []);
});
after(async () => {
	await page.close(context);
	google.uninstall();
});

describe("a mail account's settings", () => {
	it("GIVEN a new account WHEN a person signs in and says what agents may do THEN the page follows each step", async () => {
		const b = page.browser;
		const account = await newHere();
		await open(account);
		await b.wait(`document.querySelector("[data-mail-mailbox=none]")`);
		await shot("1-new");

		await b.click("[data-providers-start]");
		await b.click("[data-providers-method-start=gmail]");
		await b.wait(`document.querySelector("[data-providers-prompt=secret]")`);
		await shot("2-file");
		await b.type("[data-providers-prompt=secret]", CLIENT_FILE);
		await b.click("[data-providers-submit]");
		// On this computer the browser would come back by itself; from another the field is there at once.
		await b.click("[data-providers-doesnt-work]");
		await b.wait(`document.querySelector("[data-providers-prompt=manual_code]")`);
		await shot("3-address");
		const address = await b.evaluate<string>(
			`(document.querySelector("a[data-providers-open]") ?? document.querySelector("[data-providers-open] a")).href`,
		);
		await b.type("[data-providers-prompt=manual_code]", google.allows(address));
		await b.click("[data-providers-submit]");
		await b.wait(`document.querySelector("[data-mail-mailbox=connected]")`);

		await b.click("[data-mail-may-change]");
		for (const label of LABELS) await tick(label);
		assert.deepEqual(await allowed(account), LABELS);

		await pick("from", "Waiting");
		assert.equal(await rule(account), null, "half a move is no move");
		await pick("to", "Keep");
		await b.wait(`document.querySelector("[data-mail-move=on]")`);
		assert.deepEqual(await rule(account), { from: "Waiting", to: "Keep" });

		await agentsAnswer(world, [toolCall("watch", { account }), "I watch it."]);
		await say(world, await newChat(world, "Mail"), "Watch my mail");
		await open(account);
		await b.wait(`document.querySelector("[data-mail-stop]") && ${ticksShown} === 6`);
		await b.size(tall(DESKTOP, 1000));
		await shot("4-connected");
		await b.size(tall(PHONE, 1200));
		await shot("5-phone");
		await b.size(DESKTOP);

		await pick("from", "");
		await b.wait(`document.querySelector("[data-mail-move=off]")`);
		assert.equal(await rule(account), null);
		await b.click("[data-mail-stop]");
		await b.wait(`!document.querySelector("[data-mail-stop]")`);
	});

	it("GIVEN a mailbox with 40 labels WHEN the settings open THEN the allowed ones show, and all of them on a press", async () => {
		const b = page.browser;
		google.labels.clear();
		for (const [at, name] of [...LABELS, ...MANY].entries()) google.labels.set(`Label_${at + 1}`, name);
		const account = await connected(["Keep", "Noise", "Taxes 2025"]);
		google.labels.delete(`Label_${LABELS.indexOf("Noise") + 1}`);
		await open(account);
		await b.wait(`${ticksShown} === 3`);
		assert.deepEqual(await namesShown(), ["Keep", "Noise", "Taxes 2025"]);
		await b.size(tall(PHONE, 900));
		await shot("6-many-folded-phone");
		await b.size(DESKTOP);
		await shot("6-many-folded-desktop");

		await b.click("[data-mail-all-labels]");
		await b.wait(`${ticksShown} === 40`);
		// The allowed ones stay first, and no row moves when one is ticked.
		const before = await namesShown();
		await tick("Travel");
		assert.deepEqual(await namesShown(), before);
		assert.deepEqual(await allowed(account), ["Keep", "Noise", "Taxes 2025", "Travel"]);
		await b.size(tall(DESKTOP, 2300));
		await shot("7-many-desktop");
		await b.size(tall(PHONE, 2900));
		await shot("8-many-phone");
		const cut = `[...document.querySelectorAll("li *")].filter((part) =>
			getComputedStyle(part).textOverflow === "ellipsis" && part.scrollWidth > part.clientWidth)
			.map((part) => part.textContent)`;
		assert.deepEqual(await b.evaluate(cut), [], "every name is read whole");
	});

	it("GIVEN open settings WHEN the account changes again and again THEN the mailbox's labels aren't asked for again", async () => {
		const b = page.browser;
		const account = await connected(["Keep"]);
		const asked = () => google.calls.filter((tool) => tool === "list_labels").length;
		const before = asked();
		await open(account);
		await b.wait(`${ticksShown} === 6`);
		for (const mayChange of [true, false, true]) {
			await atAccount(account, (edit, ctx) => edit.setMayChange({ mayChange }, ctx));
			await b.wait(
				`document.querySelector("[data-mail-may-change]").getAttribute("aria-checked") === "${mayChange}"`,
			);
		}
		assert.equal(asked() - before, 1);
	});

	it("GIVEN 20 allowed labels WHEN all are shown THEN no more can be ticked", async () => {
		const b = page.browser;
		google.labels.clear();
		for (const [at, name] of [...LABELS, ...MANY].entries()) google.labels.set(`Label_${at + 1}`, name);
		const account = await connected([...LABELS, ...MANY].slice(0, 20));
		await open(account);
		await b.wait(`document.querySelector("[data-mail-labels-full]")`);
		await b.click("[data-mail-all-labels]");
		await b.wait(`${ticksShown} === 40`);
		assert.equal(await b.evaluate(`document.querySelectorAll("[data-mail-label][data-disabled]").length`), 20);
	});

	it("GIVEN labels that can't be read WHEN the settings open THEN the text box stays, until a new sign-in", async () => {
		const b = page.browser;
		const account = await connected(["Keep"]);
		google.failing = { times: 99, status: 400, tool: "list_labels" };
		await open(account);
		await b.wait(`document.querySelector("[data-mail-labels]")`);
		assert.equal(await b.evaluate(`document.querySelector("[data-mail-labels]").value`), "Keep");
		assert.equal(await b.evaluate(ticksShown), 0);
		assert.match(await b.evaluate<string>("document.body.innerText"), /labels can't be read/);
		await b.size(tall(PHONE, 1000));
		await shot("9-unreadable-phone");
		await b.size(DESKTOP);
		await shot("9-unreadable-desktop");

		google.failing = { times: 0, status: 503 };
		await b.click("[data-providers-start]");
		await b.wait(
			`document.querySelector("[data-providers-prompt=manual_code]") || document.querySelector("[data-providers-doesnt-work]")`,
		);
		await b.click("[data-providers-doesnt-work]");
		await b.wait(`document.querySelector("[data-providers-prompt=manual_code]")`);
		const address = await b.evaluate<string>(
			`(document.querySelector("a[data-providers-open]") ?? document.querySelector("[data-providers-open] a")).href`,
		);
		await b.type("[data-providers-prompt=manual_code]", google.allows(address));
		await b.click("[data-providers-submit]");
		await b.wait(`${ticksShown} === 6`);
	});
});

/** A made-up mailbox's other labels, some of them long. */
const MANY = [
	"Bank",
	"Car",
	"Clubs",
	"Family",
	"Family/Photos from the summer house and the winters there",
	"Flat",
	"Flat/Electricity",
	"Flat/Water",
	"Friends",
	"Garden",
	"Health",
	"Health/Dentist",
	"Insurance",
	"Invoices from suppliers that still have to be checked",
	"Library",
	"Orders",
	"Pension",
	"Phone",
	"Projects",
	"Projects/Boat",
	"Projects/Shed",
	"Returns",
	"School",
	"Subscriptions",
	"Taxes 2023",
	"Taxes 2024",
	"Taxes 2025",
	"Tickets",
	"Travel",
	"Travel/Passports and visas",
	"Volunteering",
	"Warranties",
	"Work",
	"Zoo",
];

const ticksShown = `document.querySelectorAll("[data-mail-label]").length`;
const namesShown = () =>
	page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-mail-label]")].map((box) => box.getAttribute("data-mail-label"))`,
	);

const newHere = async (): Promise<AccountId> => {
	const account = await newAccount(world, world.pi);
	made.push(account);
	return account;
};

/** An account with a mailbox, whose agents may use `labels`. */
const connected = async (labels: readonly string[]): Promise<AccountId> => {
	const account = await newHere();
	await signIn(world, { place: world.pi, account });
	await atSettings(world, { place: world.pi, account }, (edit, ctx) => edit.setLabels({ labels: [...labels] }, ctx));
	return account;
};

const open = (account: AccountId): Promise<void> => page.open(`/w/${world.pi}/t/${account}/settings`);
const shot = (name: string): Promise<void> => page.browser.screenshot(join(SHOTS, `mail-${name}.png`));

/** Ticks or unticks a label and waits for the page to show that it is saved. */
async function tick(label: string): Promise<void> {
	const box = `[data-mail-label=${JSON.stringify(label)}]`;
	const b = page.browser;
	await b.wait(`document.querySelector(${JSON.stringify(box)})?.matches(":not([data-disabled])")`);
	const was = await b.evaluate<string>(`document.querySelector(${JSON.stringify(box)}).getAttribute("aria-checked")`);
	await b.click(box);
	await b.wait(`document.querySelector(${JSON.stringify(box)}).getAttribute("aria-checked") !== "${was}"`);
}

/** Picks a label for one end of the move; "" picks none. */
async function pick(end: "from" | "to", label: string): Promise<void> {
	const b = page.browser;
	await b.click(`[data-mail-move-${end}]`);
	const option = `[data-pick-option=${JSON.stringify(label)}]`;
	await b.settled(option);
	await b.click(option);
	await b.wait(`!document.querySelector("[data-pick-option]")`);
}

const atAccount = <A>(account: AccountId, work: Parameters<typeof atSettings<A>>[2]): Promise<A> =>
	atSettings(world, { place: world.pi, account }, work);
const allowed = (account: AccountId): Promise<readonly string[]> =>
	atAccount(account, (edit, ctx) => until(edit.view, () => true, within("the account", ctx))).then((v) => v.labels);
const rule = (account: AccountId) =>
	atAccount(account, (edit, ctx) => until(edit.moveRule, () => true, within("the move", ctx)));
