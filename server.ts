// The plugin on the server: the account kind over its store, and the sign-in to Google.

import {
	type Caller,
	contribute,
	defineFacet,
	forbidden,
	type PersonId,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CredentialFlows, CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { MailAccounts } from "./accounts.server.ts";
import { serveAccounts } from "./accounts.ts";
import { ACCOUNT_FLOW, type AccountFacts, AccountKind, GMAIL } from "./contract.ts";
import { mailPlugin } from "./plugin.ts";
import { mailSignInFlow } from "./sign-ins.ts";

export default defineFacet((host, self) => {
	serveAccounts(host);
	self.contribute(CredentialFlows, [mailSignInFlow]);
	contribute(host, mailPlugin.id("forget"), (part) => {
		const accounts = part.get(MailAccounts, {});
		part.contribute(SessionRemoved, async (session, ctx) => {
			await accounts.forgetSession({ session }, ctx);
		});
	});
	thingServer(host, AccountKind, {
		implement: ({ thing, caller, self }) => {
			const accounts = self.get(MailAccounts, {});
			const stored = self.liveQuery(accounts.view.one, { account: thing }, { first: 1 });
			const service = self.liveQuery(accounts.service.one, { account: thing }, { first: 1 });
			const moveRule = self.liveQuery(accounts.moveRule.one, { account: thing }, { first: 1 });
			return {
				view: () =>
					self.derive([stored, service], ([{ rows }, kept]) => {
						const [view = DELETED] = rows;
						return { ...view, service: view.signedIn ? (kept.rows[0] ?? GMAIL) : null };
					}),
				moveRule: () => self.derive([moveRule], ([{ rows }]) => rows[0] ?? null),
				search: (asked, ctx) => accounts.search({ account: thing, asked }, ctx),
				readEmail: ({ email }, ctx) => accounts.readEmail({ account: thing, email }, ctx),
				sort: (asked, ctx) => accounts.sort({ account: thing, asked }, ctx),
				move: ({ email }, ctx) => accounts.move({ account: thing, email }, ctx),
				draft: (asked, ctx) => accounts.draft({ account: thing, asked }, ctx),
				watch: (_args, ctx) => accounts.watch({ account: thing, session: chatOf(caller) }, ctx),
				unwatch: (_args, ctx) =>
					accounts.unwatch(
						caller.kind === "agent" ? { account: thing, session: caller.session } : { account: thing },
						ctx,
					),
				mailboxLabels: (_args, ctx) => accounts.mailboxLabels({ account: thing }, ctx),
				setLabels: ({ labels }, ctx) => accounts.setLabels({ account: thing, labels }, ctx),
				setMoveRule: ({ rule }, ctx) => accounts.setMoveRule({ account: thing, rule }, ctx),
				setMayChange: ({ mayChange }, ctx) => accounts.setMayChange({ account: thing, mayChange }, ctx),
				startSignIn: async ({ method }, ctx) =>
					(await ctx.get(CredentialSignIns, { person: personOf(caller) })).start(
						{ flow: ACCOUNT_FLOW, method, thing },
						ctx,
					),
				signIn: ({ attempt }, ctx) =>
					accounts.keepSignIn({ account: thing, person: personOf(caller), attempt }, ctx),
				signOut: (_args, ctx) => accounts.signOut({ account: thing }, ctx),
			};
		},
		// Pages from before accounts had a service, and from before they had a move.
		accepts: { 1: { state: { view: ({ service: _, ...view }) => view } }, 2: {} },
		making: async ({ thing }, ctx) => {
			await (await ctx.get(MailAccounts, {})).make({ account: thing }, ctx);
		},
		// The vault drops its sign-in with it.
		deleted: async (thing, ctx) => {
			await (await ctx.get(MailAccounts, {})).clear({ account: thing }, ctx);
		},
	});
});

/** What an account shows between its row's end and its own. */
const DELETED: AccountFacts = { signedIn: false, labels: [], mayChange: false, watching: null };

function chatOf(caller: Caller): SessionId {
	if (caller.kind !== "agent") throw forbidden("mail: only an agent asks for its own chat to be told of new email");
	return caller.session;
}

function personOf(caller: Caller): PersonId {
	if (caller.kind !== "person") throw forbidden("mail: only a person signs in to a mailbox");
	return caller.person;
}
