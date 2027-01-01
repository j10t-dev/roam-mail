// Signing in to Proton Mail: the person signs in to Proton Mail Bridge itself, on the computer Roam runs on, and gives
// this plugin only the password Bridge makes for mail programs. Their Proton password never comes here.

import type { CredentialInteraction } from "@earendil-works/pi-roam/v1/server/auth";
import { PROTON } from "./contract.ts";
import { ImapLost } from "./imap.ts";
import { type BridgeSignIn, NotSignedIn, openBridge } from "./proton.ts";

/** A sign-in as the vault keeps it. */
export type ProtonSignIn = BridgeSignIn & { readonly service: typeof PROTON };

/** Where Bridge listens unless someone changed it. */
const BRIDGE = { host: "127.0.0.1", port: 1143 } as const;

/** Asks for what Bridge shows, tries it, and keeps the certificate Bridge has now: no other program gets the password. */
export async function signInToProton(interaction: CredentialInteraction): Promise<ProtonSignIn> {
	const { signal } = interaction;
	const user = await interaction.prompt({
		type: "text",
		message: "The username Proton Mail Bridge shows for your account.",
		placeholder: "you@proton.me",
		signal,
	});
	const password = await interaction.prompt({
		type: "secret",
		message:
			"The password Proton Mail Bridge shows beside it. This is not your Proton password: never type that here.",
		signal,
	});
	const port = Number(process.env.MAIL_BRIDGE_PORT ?? BRIDGE.port);
	const signIn = { ...BRIDGE, port, user: user.trim(), password: password.trim(), certificate: undefined };
	try {
		const connection = await openBridge(signIn);
		const { certificate } = connection;
		connection.close();
		return { ...signIn, certificate, service: PROTON };
	} catch (error) {
		throw new Error(whyNot(error));
	}
}

const whyNot = (error: unknown): string => {
	if (error instanceof NotSignedIn) return "Bridge doesn't take these. Copy both again from what Bridge shows.";
	if (error instanceof ImapLost) return "Proton Mail Bridge isn't running on the computer Roam runs on.";
	return "Proton Mail Bridge couldn't be reached. Try again.";
};
