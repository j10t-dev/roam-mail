// Signing in at Google with the person's own Google Cloud client, and the sign-in kept in Roam's vault. Google lets such
// a client send the browser back to this computer only. From anywhere else the person pastes the address it ended on.

import type { Context, JsonValue, Reference } from "@earendil-works/pi-roam/v1";
import {
	completeMcpSignIn,
	createMcpAuthProvider,
	listenForLoopbackSignIn,
	type McpOAuthServerStore,
	type McpOAuthState,
	McpSignInCancelledError,
	OAuthError,
	startMcpSignIn,
	waitForLoopbackSignIn,
} from "@earendil-works/pi-roam/v1/server";
import {
	type CredentialFlow,
	type CredentialInteraction,
	returnPageHtml,
} from "@earendil-works/pi-roam/v1/server/auth";
import { type Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { MailAccounts } from "./accounts.server.ts";
import { ACCOUNT_FLOW, type AccountId, GMAIL } from "./contract.ts";
import { GMAIL_SCOPES, GMAIL_SERVER, type GmailAuth } from "./gmail.ts";
import { messages } from "./messages.ts";

/** The person's Google Cloud client. */
export type GoogleClient = { readonly id: string; readonly secret: string };

/** A sign-in as the vault keeps it. */
export type GmailSignIn = {
	readonly service: typeof GMAIL;
	readonly client: GoogleClient;
	readonly state: McpOAuthState;
};

/** The sign-in of a mail account. The client file is asked for once: signing in again uses the client kept before. */
export const gmailSignInFlow: CredentialFlow = {
	flow: ACCOUNT_FLOW,
	failures: "own",
	methods: [{ method: GMAIL, label: messages.message("signInGoogle") }],
	run: async (interaction, { thing }, ctx) => {
		// Cast: only an account starts this flow, and always for itself.
		const account = thing as AccountId;
		const kept = await (await ctx.get(MailAccounts, {})).client({ account }, ctx);
		const client = kept ?? (await askForClient(interaction));
		const signIn: GmailSignIn = { service: GMAIL, client, state: await signInAtGoogle(client, interaction) };
		// Cast: the sign-in's state is JSON.
		return signIn as unknown as JsonValue;
	},
};

const askForClient = async (interaction: CredentialInteraction): Promise<GoogleClient> => {
	const pasted = await interaction.prompt({
		type: "secret",
		message: "Open the file Google gave you (client_secret….json), copy all of its text and paste it here.",
		placeholder: '{"installed":{"client_id":…',
		signal: interaction.signal,
	});
	const file = readClientFile(pasted);
	if (Option.isNone(file))
		throw new Error("That isn't the text of a client file for a desktop app. Paste everything in the file.");
	const { client_id, client_secret } = file.value.installed;
	return { id: client_id, secret: client_secret };
};

const readClientFile = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			installed: Schema.Struct({ client_id: Schema.NonEmptyString, client_secret: Schema.NonEmptyString }),
		}),
	),
);

async function signInAtGoogle(client: GoogleClient, interaction: CredentialInteraction): Promise<McpOAuthState> {
	const store = storeInMemory();
	const { callback, redirectUrl } = await listenForLoopbackSignIn({
		...oauthOf(client),
		store,
		renderPage: ({ ok }) => returnPageHtml(ok ? "received" : "failed"),
	});
	try {
		const options = { ...oauthOf(client), store, redirectUrl, signal: interaction.signal };
		const start = await startMcpSignIn(options);
		// Nothing is kept yet, so there is nothing to renew.
		if (start.kind !== "redirect") throw new Error("Google didn't ask for a sign-in. Try again.");
		const page = new URL(start.authorizationUrl);
		// Both are needed for a sign-in that lasts longer than an hour, also when someone signs in again.
		page.searchParams.set("access_type", "offline");
		page.searchParams.set("prompt", "consent");
		interaction.notify({ type: "auth_url", url: page.href });
		const response = await waitForLoopbackSignIn({
			callback,
			authorization: start,
			signal: interaction.signal,
			promptForRedirectUrl: (signal) =>
				interaction.prompt({
					type: "manual_code",
					message: "Paste the whole address your browser ended on.",
					// Roam's form tells from it whether this browser can come back by itself.
					placeholder: redirectUrl,
					signal,
				}),
		});
		await completeMcpSignIn({ ...options, authorization: start, response });
	} catch (error) {
		throw signInFailure(error);
	} finally {
		await callback.close();
	}
	const state = await store.load();
	const granted = state?.tokens?.scope?.split(" ") ?? [];
	if (state?.tokens?.refresh_token === undefined || !GMAIL_SCOPES.every((scope) => granted.includes(scope)))
		throw new Error("Google didn't give everything this needs. Sign in again and tick every box Google shows.");
	return state;
}

/** Google's own words may repeat what was sent, so only its code is passed on. */
function signInFailure(error: unknown): Error {
	if (error instanceof McpSignInCancelledError) return error;
	if (error instanceof OAuthError) return new Error(`Google refused the sign-in (${error.code}). Try again.`);
	return new Error("The sign-in didn't finish. Try again, and paste the whole address your browser ended on.");
}

const oauthOf = ({ id, secret }: GoogleClient) => ({
	serverUrl: GMAIL_SERVER,
	clientName: "Pi",
	settings: { clientId: id, clientSecret: secret, scope: GMAIL_SCOPES.join(" ") },
});

const storeInMemory = (): McpOAuthServerStore => {
	let state: McpOAuthState | undefined;
	return {
		load: () => structuredClone(state),
		save: (next) => {
			state = structuredClone(next);
		},
		withRefreshLock: (renew) => renew(),
	};
};

/** Where the vault keeps an account's sign-in. */
export type KeptAt = { readonly thing: AccountId; readonly token: string };

/** The account's sign-in from the vault. Rejects as `withSecret` does. */
export const keptSignIn = (secrets: Reference<typeof Secrets>, at: KeptAt, context: Context): Promise<GmailSignIn> =>
	// Cast: what this plugin stored under the token.
	withSecret(secrets, at, (bytes) => JSON.parse(new TextDecoder().decode(bytes)) as GmailSignIn, context);

/**
 * What sends an account's sign-in to Google and renews it in the vault. An account needs one at a time: it keeps two
 * renewals from happening at once.
 */
export async function gmailAuth(secrets: Reference<typeof Secrets>, at: KeptAt, context: Context): Promise<GmailAuth> {
	let lacksPermission = false;
	let signIn = await keptSignIn(secrets, at, context);
	let renewals: Promise<unknown> = Promise.resolve();
	const { settings, ...oauth } = oauthOf(signIn.client);
	const provider = createMcpAuthProvider({
		...oauth,
		settings: () => settings,
		onChallenge: ({ error }) => {
			lacksPermission = error === "insufficient_scope";
		},
		store: {
			load: () => structuredClone(signIn.state),
			save: async (state) => {
				signIn = { ...signIn, state };
				await secrets.replace({ ...at, value: new TextEncoder().encode(JSON.stringify(signIn)) }, context);
			},
			withRefreshLock: (renew) => {
				const turn = renewals.then(renew, renew);
				renewals = turn.catch(() => undefined);
				return turn;
			},
		},
	});
	// A renewal Google refuses for good takes the tokens with it.
	return { provider, isOver: () => lacksPermission || signIn.state.tokens?.refresh_token === undefined };
}
