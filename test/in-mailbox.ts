import { createMcpAuthProvider, type McpOAuthState } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { GMAIL_SERVER, layerGmail } from "../gmail.ts";
import type { Mailbox, MailProblem } from "../mailbox.ts";
import { CLIENT, type GmailStandIn } from "./gmail-stand-in.ts";

/** Runs `work` on the stand-in's mailbox as someone who signed in before; rejects with the problem if it fails. */
export function inMailbox<A>(google: GmailStandIn, work: Effect.Effect<A, MailProblem, Mailbox>): Promise<A> {
	let state: McpOAuthState = {
		serverUrl: GMAIL_SERVER,
		tokens: { access_token: google.accessToken(), refresh_token: "refresh", token_type: "Bearer" },
	};
	const provider = createMcpAuthProvider({
		serverUrl: GMAIL_SERVER,
		clientName: "Pi",
		settings: () => ({ clientId: CLIENT.id, clientSecret: CLIENT.secret }),
		onChallenge: () => {},
		store: {
			load: () => structuredClone(state),
			save: (next) => {
				state = next;
			},
			withRefreshLock: (renew) => renew(),
		},
	});
	return Effect.runPromise(
		work.pipe(Effect.provide(layerGmail({ provider, isOver: () => state.tokens?.refresh_token === undefined }))),
	);
}
