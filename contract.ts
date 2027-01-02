// The plugin's one kind: a mail account (`j10t.mail.account`), a person's mailbox that the agents of the place it lives
// in may use. What agents can't do to mail has no method here.

import {
	arr,
	bool,
	described,
	EpochMs,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { messages } from "./messages.ts";
import { mailPlugin } from "./plugin.ts";

/** A label by name, as the mail service shows it. */
export const LabelName = str({ min: 1, max: 225 });
/** The most labels agents may give. */
export const LABELS_MAX = 20;
export const LabelNames = arr(LabelName, { max: LABELS_MAX });

/** The one move between two of those labels that agents may make; null: none. */
export const MoveRule = union([obj({ from: LabelName, to: LabelName }), nul()]);
export type MoveRule = Static<typeof MoveRule>;

/** Google's mail. */
export const GMAIL = "gmail";
/** Proton's mail, through Proton Mail Bridge. */
export const PROTON = "proton";
export const Service = oneOf(GMAIL, PROTON);

const ACCOUNT_FACTS = {
	signedIn: bool(),
	/** The labels agents may give. */
	labels: LabelNames,
	/** False: a trial, in which agents read but change nothing. */
	mayChange: bool(),
	/** The chat that is told of new email; null: none. */
	watching: union([
		obj({
			session: SessionId,
			checkedAt: EpochMs,
			/** Why the mailbox can't be checked, or the chat not told; null: all is well. */
			trouble: union([str(), nul()]),
		}),
		nul(),
	]),
};
/** What the store of accounts says of one: all of `AccountView` but its service. */
export const AccountFacts = obj(ACCOUNT_FACTS);
export type AccountFacts = Static<typeof AccountFacts>;

/** What a person may see of an account: no mail, and nothing of its sign-in but whether there is one, and where. */
export const AccountView = obj({ ...ACCOUNT_FACTS, service: union([Service, nul()]) });
export type AccountView = Static<typeof AccountView>;

export const EmailId = str({ min: 1, max: 200 });

export const EmailSummary = obj({
	id: str(),
	conversation: str(),
	from: str(),
	subject: str(),
	preview: str(),
	receivedAt: str(),
	labels: arr(str()),
	unread: bool(),
	inInbox: bool(),
	link: str(),
});

export const Email = obj({
	id: str(),
	conversation: str(),
	from: str(),
	to: arr(str()),
	cc: arr(str()),
	subject: str(),
	receivedAt: str(),
	labels: arr(str()),
	unread: bool(),
	inInbox: bool(),
	link: str(),
	attachments: arr(str()),
	text: str(),
	/** Whether the text was longer than what is here. */
	cut: bool(),
});

export const SearchText = str({ min: 1, max: 2000 });
export const SearchRequest = obj({ query: SearchText, page: opt(SearchText) });
export const SearchAnswer = obj({
	emails: arr(EmailSummary),
	next: union([str(), nul()]),
	heldBack: int(),
});

export const SortRequest = obj({ email: EmailId, label: opt(LabelName), markRead: opt(bool()) });
export const SortAnswer = obj({
	outcome: oneOf("changed", "would change", "unchanged", "unclear"),
	reason: str(),
	from: str(),
	subject: str(),
	labels: arr(str()),
	unread: bool(),
	link: str(),
});

const Address = str({ min: 3, max: 320 });
/** A draft's fields, in the account's method and in the agents' tool alike. */
export const DRAFT_FIELDS = {
	to: described(arr(Address, { min: 1, max: 50 }), 'Plain addresses, like "ada@example.com", without names.'),
	cc: opt(described(arr(Address, { max: 50 }), "Plain addresses.")),
	subject: str({ max: 1000 }),
	body: described(str({ min: 1, max: 100_000 }), "Plain text, no Markdown."),
	answers: opt(described(EmailId, "The id of the email it answers. Without it, the draft starts a conversation.")),
};
export const DraftRequest = obj(DRAFT_FIELDS);
export const DraftAnswer = obj({ link: str() });

/** The first version: every mailbox was Gmail's. */
const AccountKindV1 = mailPlugin.thing("account", {
	version: 1,
	make: { atLeast: editor },
	state: { view: AccountFacts },
	methods: {
		search: method(SearchRequest, SearchAnswer),
		readEmail: method(obj({ email: EmailId }), Email),
		sort: method(SortRequest, SortAnswer),
		draft: method(DraftRequest, DraftAnswer),
		/** Tells the calling agent's chat of each email that arrives from now on. */
		watch: method(obj({}), nul()),
		unwatch: method(obj({}), nul()),
		setLabels: method(obj({ labels: LabelNames }), nul()),
		setMayChange: method(obj({ mayChange: bool() }), nul()),
		startSignIn: method(obj({ method: str({ min: 1, max: 100 }) }), AttemptId),
		/** Keeps the caller's finished sign-in. */
		signIn: method(obj({ attempt: AttemptId }), nul()),
		/** Forgets the sign-in, and which emails the chat was told of. */
		signOut: method(obj({}), nul()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["view"], atLeast: viewer },
		use: {
			label: messages.message("tickUse"),
			gives: ["read", "search", "readEmail", "sort", "draft", "watch", "unwatch"],
			atLeast: participant,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "unwatch", "setLabels", "setMayChange", "startSignIn", "signIn", "signOut"],
			atLeast: editor,
		},
	},
});

/** The second: a second mail service. */
export const AccountKindV2 = AccountKindV1.evolve((e) => e.state("view", AccountView));

/**
 * A mail account. Read shows its settings; Use (agents, by being in its place) reads and sorts mail; Edit (people only)
 * signs in and says what agents may do.
 */
export const AccountKind = AccountKindV2.evolve((e) =>
	e
		.addState("moveRule", MoveRule)
		/** Moves one email as the rule says. */
		.addMethod("move", obj({ email: EmailId }), SortAnswer)
		/** Every label the mailbox has, for a person to choose from. */
		.addMethod("mailboxLabels", obj({}), obj({ labels: arr(str()) }))
		.addMethod("setMoveRule", obj({ rule: MoveRule }), nul())
		.changeTick("read", { gives: ["view", "moveRule"] })
		.changeTick("use", { gives: ["read", "search", "readEmail", "sort", "move", "draft", "watch", "unwatch"] })
		.changeTick("edit", {
			gives: [
				"read",
				"unwatch",
				"mailboxLabels",
				"setLabels",
				"setMayChange",
				"setMoveRule",
				"startSignIn",
				"signIn",
				"signOut",
			],
		}),
);

export type AccountId = IdOf<typeof AccountKind>;
export const AccountId = str<AccountId>();

/** The sign-in to an account's mail service. */
export const ACCOUNT_FLOW = flowOf(AccountKind);

// A watch as it is stored (`Watch` in `watch.ts`).
const News = union([
	obj({ _tag: lit("NewEmails"), emails: arr(str()), heldBack: int() }),
	obj({ _tag: lit("Failing"), reason: str(), since: int() }),
]);
export const StoredWatch = union([
	obj({
		since: int(),
		checkedAt: int(),
		nextCheckAt: int(),
		heldBack: union([int(), nul()]),
		trouble: union([
			obj({ reason: str(), since: int(), told: oneOf("nothing", "it fails", "sign in again") }),
			nul(),
		]),
		message: union([obj({ id: str(), news: News }), nul()]),
	}),
	nul(),
]);
