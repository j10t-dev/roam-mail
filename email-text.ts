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

/**
 * What HTML says, without its marks: enough to read an email by, not to show it. A link keeps its address. It goes
 * through the text once: whoever wrote it may want it to take forever.
 */
export function textOf(html: string): string {
	let text = "";
	let link = "";
	let at = 0;
	for (;;) {
		const mark = html.indexOf("<", at);
		text += wordsOf(html.slice(at, mark < 0 ? undefined : mark));
		if (mark < 0) break;
		const isComment = html.startsWith("<!--", mark);
		const end = html.indexOf(isComment ? "-->" : ">", mark);
		if (end < 0) break;
		at = end + (isComment ? 3 : 1);
		if (isComment) continue;
		const [, closes, name = ""] = /^(\/?)([a-z][a-z0-9]{0,15})/i.exec(html.slice(mark + 1, mark + 20)) ?? [];
		const tag = name.toLowerCase();
		if (closes === "" && UNSEEN.has(tag)) {
			const over = new RegExp(`</${tag}`, "gi");
			over.lastIndex = at;
			const found = over.exec(html);
			if (found === null) break;
			at = found.index;
		} else if (tag === "a") {
			if (closes === "/" && link !== "") text += ` (${link})`;
			link =
				closes === ""
					? (/\bhref="(https?:[^"]*)"/i.exec(html.slice(mark, Math.min(end, mark + 4000)))?.[1] ?? "")
					: "";
		} else if (BREAKS.has(closes + tag)) text += "\n";
	}
	return text
		.split("\n")
		.map((line) => line.trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** Parts of a page that nobody reads. */
const UNSEEN = new Set(["style", "script", "head", "title"]);
/** Marks that start a new line. */
const BREAKS = new Set(["br", "hr", "/p", "/div", "/tr", "/li", "/table", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6"]);
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const wordsOf = (text: string): string =>
	text
		.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name): string => {
			if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
			const code = decimal === undefined ? Number.parseInt(hex, 16) : Number(decimal);
			return code <= 0x10ffff ? String.fromCodePoint(code) : "";
		})
		.replace(/\s+/g, " ");
