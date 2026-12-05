import { describe, expect, it } from "vitest";

import { broadcastHtml, escapeHtml } from "../src/messaging/email-html.js";

describe("escapeHtml", () => {
	it("escapes the five html-significant characters", () => {
		expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
	});
});

describe("broadcastHtml", () => {
	it("puts the escaped subject in the title and heading", () => {
		const html = broadcastHtml("Hello <you>", "Body");
		expect(html).toContain("<title>Hello &lt;you&gt;</title>");
		expect(html).toMatch(/<h1[^>]*>Hello &lt;you&gt;<\/h1>/);
		expect(html).not.toContain("<you>");
	});

	it("escapes the body", () => {
		const html = broadcastHtml("S", `<script>alert("x")</script>`);
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;");
	});

	it("renders paragraphs with soft breaks, headings and lists", () => {
		const html = broadcastHtml("S", "First line\nsecond line\n\n## Plan\n- one\n- two\n\n1. a\n2. b");
		expect(html).toMatch(/<p[^>]*>First line<br>second line<\/p>/);
		expect(html).toMatch(/<h2[^>]*>Plan<\/h2>/);
		expect(html).toMatch(/<ul[^>]*>\s*<li[^>]*>one<\/li>\s*<li[^>]*>two<\/li>\s*<\/ul>/);
		expect(html).toMatch(/<ol[^>]*>\s*<li[^>]*>a<\/li>\s*<li[^>]*>b<\/li>\s*<\/ol>/);
	});

	it("renders bold, italic, labeled and bare links, trimming sentence punctuation", () => {
		const html = broadcastHtml("S", "**Bold** and _it_: [the site](https://example.com/a) or https://example.com/b.");
		expect(html).toContain("<strong>Bold</strong>");
		expect(html).toContain("<em>it</em>");
		expect(html).toMatch(/<a href="https:\/\/example.com\/a"[^>]*>the site<\/a>/);
		expect(html).toMatch(/<a href="https:\/\/example.com\/b"[^>]*>https:\/\/example.com\/b<\/a>\./);
	});

	it("leaves digits in the text alone, with or without links", () => {
		const html = broadcastHtml("S", "Doors open at 7pm on 3 May. See [the map](https://example.com/0) — 0 or 1 times.");
		expect(html).toContain("Doors open at 7pm on 3 May.");
		expect(html).toContain("— 0 or 1 times.");
		expect(html.match(/<a /g)).toHaveLength(1);
	});

	it("keeps a balanced paren in a URL and leaves non-http links literal", () => {
		const html = broadcastHtml("S", "https://en.wikipedia.org/wiki/Foo_(bar) and [x](javascript:alert(1))");
		expect(html).toContain('href="https://en.wikipedia.org/wiki/Foo_(bar)"');
		expect(html).not.toContain("javascript:alert(1)\"");
		expect(html).toContain("[x](javascript:alert(1))");
	});
});
