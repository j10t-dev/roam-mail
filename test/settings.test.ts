// A mail account's settings in a real browser: a person signs in, says what agents may do and stops a watch. It leaves
// pictures in `PI_ROAM_SHOTS`, or the temporary folder.

import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type OpenedPage, openPage, owner, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { CLIENT_FILE, GmailStandIn, LABELS } from "./gmail-stand-in.ts";
import { agentsAnswer, newAccount, newChat, PLUGIN, piOf, say, toolCall, vaultReady, type World } from "./world.ts";

const SHOTS = process.env.PI_ROAM_SHOTS ?? tmpdir();
const DESKTOP = { width: 1100, height: 900, phone: false };
const PHONE = { width: 390, height: 844, phone: true };

const google = new GmailStandIn();
let page: OpenedPage;
let world: World;
before(async () => {
	google.install();
	page = await openPage({ plugins: [PLUGIN, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
	await vaultReady(page.server);
	world = { t: page.server, owner: page.as, pi: await piOf(page.server), google };
});
after(async () => {
	const { errors } = page.browser;
	await page.close(context);
	google.uninstall();
	assert.deepEqual(errors, []);
});

describe("a mail account's settings", () => {
	it("GIVEN a new account WHEN a person signs in, allows changes and stops a watch THEN the page follows each step", async () => {
		const b = page.browser;
		const shot = async (name: string): Promise<void> => {
			await b.screenshot(join(SHOTS, `mail-${name}.png`));
		};
		const account = await newAccount(world, world.pi);
		await page.open(`/w/${world.pi}/t/${account}/settings`);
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
		await b.type("[data-mail-labels]", LABELS.join("\n"));
		await b.click("[data-mail-save]");
		await b.wait(`!document.querySelector("[data-mail-save]")`);
		await b.type("[data-mail-labels]", "\nNose");
		await b.click("[data-mail-save]");
		await b.wait(`document.body.innerText.includes('The mailbox has no label called "Nose"')`);

		await agentsAnswer(world, [toolCall("watch", { account }), "I watch it."]);
		await say(world, await newChat(world, "Mail"), "Watch my mail");
		await page.open(`/w/${world.pi}/t/${account}/settings`);
		await b.wait(`document.querySelector("[data-mail-stop]")`);
		assert.equal(await b.evaluate(`document.querySelector("[data-mail-labels]").value`), LABELS.join("\n"));
		await shot("4-connected");
		await b.size(PHONE);
		await shot("5-phone");
		await b.click("[data-mail-stop]");
		await b.wait(`!document.querySelector("[data-mail-stop]")`);
	});
});
