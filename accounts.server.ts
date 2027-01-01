// What the plugin's own server files ask of the mail accounts (`accounts.ts`).

import { bool, method, nul, obj, opt, PersonId, queries, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import {
	AccountFacts,
	AccountId,
	DraftAnswer,
	DraftRequest,
	Email,
	LabelNames,
	SearchAnswer,
	SearchRequest,
	Service,
	SortAnswer,
	SortRequest,
} from "./contract.ts";
import { mailPlugin } from "./plugin.ts";

const One = obj({ account: AccountId });

/** The Google Cloud client an account signed in with. */
const Client = union([obj({ id: str(), secret: str() }), nul()]);

/**
 * The mail accounts, one store per Roam, which also checks the watched ones. It asks nobody who they are: the things
 * layer admits whoever calls an account's methods.
 */
export const MailAccounts = mailPlugin.local("accounts", {
	version: 2,
	params: {},
	members: {
		view: queries(AccountFacts, { one: One }),
		/** The mail service of an account; none for one that signed in before there was a choice: Gmail. */
		service: queries(Service, { one: One }),
		make: method(One, nul()),
		clear: method(One, nul()),
		/** The client it signed in with, to sign in again; null without one, or when the vault lost it. */
		client: method(One, Client),
		keepSignIn: method(obj({ account: AccountId, person: PersonId, attempt: AttemptId }), nul()),
		signOut: method(One, nul()),
		setLabels: method(obj({ account: AccountId, labels: LabelNames }), nul()),
		setMayChange: method(obj({ account: AccountId, mayChange: bool() }), nul()),
		search: method(obj({ account: AccountId, asked: SearchRequest }), SearchAnswer),
		readEmail: method(obj({ account: AccountId, email: str() }), Email),
		sort: method(obj({ account: AccountId, asked: SortRequest }), SortAnswer),
		draft: method(obj({ account: AccountId, asked: DraftRequest }), DraftAnswer),
		watch: method(obj({ account: AccountId, session: SessionId }), nul()),
		/** Ends the account's watch; with `session`, only that chat's. */
		unwatch: method(obj({ account: AccountId, session: opt(SessionId) }), nul()),
		/** Ends every watch of a chat that is gone. */
		forgetSession: method(obj({ session: SessionId }), nul()),
	},
});
