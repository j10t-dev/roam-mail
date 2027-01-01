import { mailPlugin } from "./plugin.ts";

/** The plugin's texts people read, by key. */
export const messages = mailPlugin.messages({
	en: {
		kindTitle: "Mail account",
		tickRead: "See its settings",
		tickUse: "Read, sort and draft",
		tickEdit: "Change its settings",
		signInGoogle: "Gmail, at Google",
		signInProton: "Proton Mail, through Proton Mail Bridge",
		// Its settings.
		signedOut: "No mailbox is connected yet. Sign in, then agents here can read it.",
		signedIn: "Connected. Agents here can read this mailbox. They can never send, delete or archive.",
		signIn: "Connect a mailbox",
		signInAgain: "Sign in again",
		signOut: "Sign out",
		sorting: "Sorting",
		mayChange: "Agents may change emails",
		mayChangeOn: "They may add one of the labels below, mark as read and write drafts.",
		mayChangeOff: "Trial: they say what they would do and change nothing.",
		labels: "Labels they may use, as the mailbox shows them, one per line",
		save: "Save",
		telling: "New email",
		watching: (time: string) => `A chat here is told of each new email. Last check: ${time}.`,
		notWatching: "No chat is told of new email. Ask an agent here to watch this mailbox.",
		stopTelling: "Stop telling it",
		trouble: (reason: string) => `Not working now: ${reason}`,
		problem: (reason: string) => reason,
		unknownLabel: (names: string) => `The mailbox has no label called ${names}.`,
	},
});
