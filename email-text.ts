// The text of an email as it came: its plain part, or its HTML without the marks.

import PostalMime from "postal-mime";

export type ReadEmail = {
	readonly from: string;
	readonly to: string[];
	readonly cc: string[];
	readonly subject: string;
	readonly text: string;
	readonly attachments: string[];
	readonly messageId: string;
	/** The emails this one follows, the first of the conversation first. */
	readonly references: readonly string[];
};

/** Reads a whole email, or only its head: then the text is empty. */
export async function readEmail(raw: Buffer): Promise<ReadEmail> {
	const email = await PostalMime.parse(raw);
	const sender = email.from ?? { name: "", address: "" };
	const from = sender.address ?? "";
	return {
		from: sender.name === "" ? from : `${sender.name} <${from}>`,
		to: addressesOf(email.to),
		cc: addressesOf(email.cc),
		subject: email.subject ?? "",
		text: (email.text ?? textOf(email.html ?? "")).trim(),
		attachments: email.attachments.map(({ filename }): string => filename ?? "unnamed"),
		messageId: idsIn(email.messageId)[0] ?? "",
		references: idsIn(email.references ?? email.inReplyTo),
	};
}

const idsIn = (text = ""): readonly string[] => text.match(/<[^<>\s]+>/g) ?? [];

const addressesOf = (addresses: readonly { readonly address?: string }[] = []): string[] =>
	addresses.flatMap(({ address }): string[] => (address === undefined || address === "" ? [] : [address]));

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** What HTML says, without its marks: enough to read an email by, not to show it. A link keeps its address. */
export const textOf = (html: string): string =>
	html
		.replace(/<!--.*?-->|<(style|script|head|title)\b.*?<\/\1\s*>/gis, "")
		.replace(/\s+/g, " ")
		.replace(/<a\b[^>]*\bhref="(https?:[^"]*)"[^>]*>(.*?)<\/a\s*>/gi, "$2 ($1)")
		.replace(/<(?:br|hr|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table)\b[^>]*>/gi, "\n")
		.replace(/<[^>]*>/g, "")
		.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (whole, decimal, hex, name): string => {
			if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
			const code = decimal === undefined ? Number.parseInt(hex, 16) : Number(decimal);
			return code <= 0x10ffff ? String.fromCodePoint(code) : "";
		})
		.replace(/[ \t]*\n[ \t]*/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
