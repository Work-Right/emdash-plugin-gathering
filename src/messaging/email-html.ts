/**
 * HTML for organizer-written email broadcasts: a neutral, inline-styled
 * layout around a light-markdown body. Ported from buildtreat's
 * email-template.ts without the site branding. Every organizer string is
 * escaped before any markup is added; only http(s) links become anchors.
 */

export function escapeHtml(s: string): string {
	return s
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

const BODY_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const INK = "#1a1a1a";
const INK_SOFT = "#3d3d3d";
const P_STYLE = `margin:0 0 16px;font-family:${BODY_STACK};font-size:16px;line-height:1.55;color:${INK_SOFT};`;
const H1_STYLE = `margin:0 0 24px;font-family:${BODY_STACK};font-size:26px;font-weight:bold;line-height:1.2;color:${INK};`;
const H2_STYLE = `margin:28px 0 12px;font-family:${BODY_STACK};font-size:20px;font-weight:bold;line-height:1.25;color:${INK};`;
const H3_STYLE = `margin:24px 0 10px;font-family:${BODY_STACK};font-size:16px;font-weight:bold;line-height:1.3;color:${INK};`;

const URL_RE = /https?:\/\/[^\s&]+(?:&amp;[^\s&]+)*/g;
const LABELED_LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g;

function anchor(href: string, label: string): string {
	return `<a href="${href}" style="color:${INK};text-decoration:underline;">${label}</a>`;
}

/**
 * Sentence punctuation right after a bare URL belongs to the sentence. A
 * closing paren is only trimmed when it doesn't balance one inside the URL.
 */
function trimUrl(match: string): string {
	let url = match;
	for (;;) {
		const last = url.at(-1) ?? "";
		if (last === ")") {
			const open = url.split("(").length - 1;
			const close = url.split(")").length - 1;
			if (close <= open) break;
		} else if (!".,;:!?".includes(last)) {
			break;
		}
		url = url.slice(0, -1);
	}
	return url;
}

function emphasis(escaped: string): string {
	return escaped
		.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
		.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s.,;:!?)])/g, "$1<em>$2</em>");
}

/**
 * Inline markup on already-escaped text: `[label](https://…)`, bare http(s)
 * URLs, `**bold**`, `_italic_`. Links are held out while emphasis runs so
 * markers never rewrite an href.
 */
function inlineMarkup(escaped: string): string {
	const held: string[] = [];
	const hold = (html: string) => `${held.push(html) - 1}`;
	const withLinks = escaped
		.replace(LABELED_LINK_RE, (_, label: string, url: string) => hold(anchor(url, emphasis(label))))
		.replace(URL_RE, (match) => {
			const url = trimUrl(match);
			return hold(anchor(url, url)) + match.slice(url.length);
		});
	return emphasis(withLinks).replace(/(\d+)/g, (_, i: string) => held[Number(i)] ?? "");
}

const HEADING_RE = /^(#{1,3})(?:\s+|(?=[A-Za-z]))(.+)$/;
const BULLET_RE = /^[-*•]\s+/;
const NUMBER_RE = /^\d+[.)]\s+/;

function inline(text: string): string {
	return inlineMarkup(escapeHtml(text));
}

function heading(level: number, text: string): string {
	return level < 3 ? `<h2 style="${H2_STYLE}">${inline(text)}</h2>` : `<h3 style="${H3_STYLE}">${inline(text)}</h3>`;
}

function list(lines: string[], marker: RegExp, tag: "ul" | "ol"): string {
	const items: string[][] = [];
	for (const line of lines) {
		if (marker.test(line)) items.push([line.replace(marker, "")]);
		else items.at(-1)?.push(line);
	}
	const li = items.map((item) => `<li style="margin:0 0 6px;">${item.map(inline).join("<br>")}</li>`).join("\n");
	return `<${tag} style="${P_STYLE}padding-left:24px;">\n${li}\n</${tag}>`;
}

function block(lines: string[]): string {
	const first = lines[0] ?? "";
	if (BULLET_RE.test(first)) return list(lines, BULLET_RE, "ul");
	if (NUMBER_RE.test(first)) return list(lines, NUMBER_RE, "ol");
	return `<p style="${P_STYLE}">${lines.map(inline).join("<br>")}</p>`;
}

/**
 * Blank lines separate blocks; `#`–`###` lines are headings; a block opening
 * with `- `, `* `, `• ` or `1. ` is a list; anything else is a paragraph
 * with single newlines as soft breaks.
 */
function blocks(body: string): string {
	const out: string[] = [];
	let run: string[] = [];
	const flush = () => {
		if (run.length) out.push(block(run));
		run = [];
	};
	for (const raw of body.split("\n")) {
		const line = raw.trim();
		const h = HEADING_RE.exec(line);
		if (!line) {
			flush();
		} else if (h) {
			flush();
			out.push(heading(h[1]!.length, h[2]!.trim()));
		} else {
			run.push(line);
		}
	}
	flush();
	return out.join("\n");
}

export function broadcastHtml(subject: string, body: string): string {
	const title = escapeHtml(subject);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
<tr><td>
<h1 style="${H1_STYLE}">${title}</h1>
${blocks(body)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
