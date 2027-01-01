// The real Proton Mail Bridge, signed in to a made-up account on Proton's own stand-in server. How to start both:
// `docs/testing-with-bridge.md`.

import { setTimeout } from "node:timers/promises";
import { type MadeUpProton, rawOf } from "./bridge-stand-in.ts";

/** `MAIL_TEST_BRIDGE`: the control address, the port, the user and Bridge's password, with spaces between. */
export function realBridge(told: string): MadeUpProton {
	const [control = "", port = "", user = "", password = ""] = told.split(" ");
	const ask = (path: string, body?: string): Promise<Response> =>
		fetch(control + path, body === undefined ? {} : { method: "POST", body });
	const emails = async () =>
		((await (await ask("/state")).json()) as { Subject: string; Unread: boolean; Labels: string[] }[]).map(
			({ Subject, Unread, Labels }) => ({
				subject: Subject,
				unread: Unread,
				in: Labels.map((name) =>
					name === "Inbox" ? "INBOX" : LABELS_OF_PROTON.has(name) ? name : `Labels/${name}`,
				),
			}),
		);
	return {
		signIn: { host: "127.0.0.1", port: Number(port), certificate: undefined, user, password },
		arrives: async (email) => {
			await ask(`/mail${email.spam === true ? "?spam" : ""}`, rawOf(email));
			// Bridge asks Proton for news every twenty to forty seconds.
			await setTimeout(42_000);
		},
		emails,
		unreachable: async (is) => {
			await ask(is ? "/offline?on" : "/offline", "");
			await setTimeout(1000);
		},
		endSignIn: async () => {
			await ask("/revoke", "");
			await setTimeout(40_000);
		},
		close: async () => {},
	};
}

const LABELS_OF_PROTON = new Set(["All Mail", "Spam", "Trash", "Drafts", "AllDrafts", "Archive", "Sent"]);
