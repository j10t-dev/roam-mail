// What agents read of an email written in HTML.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { textOf } from "../email-text.ts";

describe("the text of HTML", () => {
	for (const [what, html, text] of [
		["paragraphs", "<p>One</p><p>Two<br>three</p>", "One\nTwo\nthree"],
		["styles and comments", "<head><title>x</title></head><style>p{}</style><!-- hidden -->Seen", "Seen"],
		["a link", '<a class="b" href="https://example.com/x">Look</a> here', "Look (https://example.com/x) here"],
		["entities", "Lamps &amp; more&nbsp;&#33;&#x21; &unknown;", "Lamps & more !! &unknown;"],
		["a mark that never closes", "Before <a href=", "Before"],
	] as const)
		it(`GIVEN ${what} WHEN it is read THEN only the words are left`, () => {
			assert.equal(textOf(html), text);
		});

	for (const part of ["<!--", "<style ", "<style>", "<a ", "<", '<a href="', "&#32;", "&", "<br>", " ", "<a>"])
		it(`GIVEN two megabytes of "${part}" WHEN it is read THEN it takes no time worth noticing`, () => {
			const start = performance.now();
			textOf(part.repeat(2_000_000 / part.length));
			assert.ok(performance.now() - start < 2000);
		});
});
