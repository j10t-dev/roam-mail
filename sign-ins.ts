// The ways to sign in to a mailbox, and what the vault keeps of each: one entry here for every mail service.

import type { Context, JsonValue, Reference } from "@earendil-works/pi-roam/v1";
import type { CredentialFlow } from "@earendil-works/pi-roam/v1/server/auth";
import { type Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import type * as Layer from "effect/Layer";
import { MailAccounts } from "./accounts.server.ts";
import { ACCOUNT_FLOW, type AccountId, GMAIL, PROTON } from "./contract.ts";
import { layerGmail } from "./gmail.ts";
import { type GmailSignIn, gmailAuth, signInToGmail } from "./gmail-sign-in.ts";
import type { Listen, Mailbox, MailProblem } from "./mailbox.ts";
import { messages } from "./messages.ts";
import { layerProton, listenProton } from "./proton.ts";
import { type ProtonSignIn, signInToProton } from "./proton-sign-in.ts";

/** A sign-in as the vault keeps it. */
export type MailSignIn = GmailSignIn | ProtonSignIn;

/** Where the vault keeps an account's sign-in. */
export type KeptAt = { readonly thing: AccountId; readonly token: string };

/** The sign-in of a mail account, to the service the person picks. */
export const mailSignInFlow: CredentialFlow = {
	flow: ACCOUNT_FLOW,
	failures: "own",
	methods: [
		{ method: GMAIL, label: messages.message("signInGoogle") },
		{ method: PROTON, label: messages.message("signInProton") },
	],
	run: async (interaction, { thing, method }, ctx) => {
		// Casts: only an account starts this flow, and always for itself; a sign-in is JSON.
		const account = thing as AccountId;
		if (method === PROTON) return (await signInToProton(interaction)) as unknown as JsonValue;
		const kept = await (await ctx.get(MailAccounts, {})).client({ account }, ctx);
		return (await signInToGmail(interaction, kept)) as unknown as JsonValue;
	},
};

/** The account's sign-in from the vault. Rejects as `withSecret` does. */
export const keptSignIn = (secrets: Reference<typeof Secrets>, at: KeptAt, context: Context): Promise<MailSignIn> =>
	// Cast: what this plugin stored under the token.
	withSecret(secrets, at, (bytes) => JSON.parse(new TextDecoder().decode(bytes)) as MailSignIn, context);

/** What a kept sign-in opens: the mailbox, and a way to wait for new email if its service has one. */
export type OpenMailbox = {
	readonly layer: Layer.Layer<Mailbox, MailProblem>;
	readonly listen: Listen | null;
};

/** Opens a kept sign-in. One at a time for an account: it renews the sign-in in the vault. */
export async function keptMailbox(
	secrets: Reference<typeof Secrets>,
	at: KeptAt,
	context: Context,
): Promise<OpenMailbox> {
	const signIn = await keptSignIn(secrets, at, context);
	switch (signIn.service) {
		case GMAIL: {
			const auth = gmailAuth(signIn, async (renewed) => {
				await secrets.replace({ ...at, value: new TextEncoder().encode(JSON.stringify(renewed)) }, context);
			});
			// Google's server for agents has no word for new email.
			return { layer: layerGmail(auth), listen: null };
		}
		case PROTON:
			return { layer: layerProton(signIn), listen: listenProton(signIn) };
	}
}
