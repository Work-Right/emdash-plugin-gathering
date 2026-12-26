import type { RouteContext } from "emdash";
import * as v from "valibot";

import { AUDIENCES, type Audience, audienceCounts, audienceLabels, CHANNELS, type Channel, recipientsFor, resolveExtras } from "../../../src/broadcasts/audiences.js";
import { GatheringError } from "../../../src/errors.js";
import { parseEntries } from "../../../src/invites.js";
import { checkMessage, createBroadcastHandlers } from "../../../src/routes/broadcasts.js";
import type { BroadcastRecipient } from "../../../src/storage.js";
import { integer, object } from "../../../src/validation.js";
import { BAD_SESSION, type BatchedBroadcast, dmConfig, limited, loadPeople, MAX_PEOPLE, progressOf, requireDm, resendTo, retryBroadcast, sendBroadcast, UNCONFIRMED } from "../broadcasts.js";
import { actions, banner, type Block, button, confirm, header, jsonBytes, note, selectField, textField } from "./blocks.js";
import { ADMIN, type Admin, go, type Page, pager, ROWS, str, type Values, type View } from "./page.js";

const SHOW = ["all", "failed", "pending", "sent"] as const;
const state = object({
	view: v.picklist(["list", "compose", "review", "detail"]),
	cursor: v.optional(v.string()),
	/** The open broadcast. */
	id: v.optional(v.string()),
	show: v.optional(v.picklist(SHOW)),
	/** First recipient listed. */
	from: v.optional(integer),
});
type State = v.InferOutput<typeof state>;
const START: State = { view: "list" };

const channelLabels: Record<Channel, string> = { email: "Email", dm: "Bluesky DM" };
const NOBODY = "nobody";
/** What one box may hold, so the page that shows it again stays inside EmDash's 64 KB a string. */
const BOX_BYTES = 60 * 1024;
const MAX_EXTRAS = 100;

/** A message being written, one per organizer. It's saved so the page can carry its id instead of its text. */
interface Draft {
	/** New whenever the message changes, and the broadcast's id once sent: the same message can't go out twice. */
	id: string;
	channel: Channel;
	audience: Audience | null;
	extras: string[];
	subject: string;
	body: string;
}
const MESSAGE = ["channel", "audience", "extras", "subject", "body"] as const;
const draftKey = (admin: Admin) => `state:broadcastDraft:${admin.user}`;
const readDraft = (admin: Admin) => admin.kv.get<Draft>(draftKey(admin));

const title = (b: Pick<BatchedBroadcast, "channel" | "subject" | "body">) => (b.channel === "email" ? b.subject : b.body.length > 60 ? `${b.body.slice(0, 60)}…` : b.body);
const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

// ── Compose ──

function readMessage(values: Values): Omit<Draft, "id"> {
	const channel = CHANNELS.find((c) => c === values.channel) ?? "email";
	const audience = AUDIENCES.find((a) => a === values.audience) ?? null;
	const extras = parseEntries(str(values, "extras"));
	return { channel, audience, extras, subject: channel === "email" ? str(values, "subject") : "", body: str(values, "body") };
}

function check(message: Omit<Draft, "id">) {
	checkMessage(message.channel, message);
	if (message.subject.length > 300) throw GatheringError.badRequest("The subject can be at most 300 characters.");
	if (message.body.length > 20_000 || jsonBytes(message.body) > BOX_BYTES) throw GatheringError.badRequest("That message is too long. Keep it under 20,000 characters.");
	if (message.extras.length > MAX_EXTRAS || jsonBytes(message.extras) > BOX_BYTES || message.extras.some((e) => e.length > 320)) throw GatheringError.badRequest(`Add at most ${MAX_EXTRAS} extra people.`);
	if (!message.audience && !message.extras.length) throw GatheringError.badRequest("Choose an audience, or add people by hand.");
}

async function compose(admin: Admin, view: View<State>): Promise<Block[]> {
	const draft = await readDraft(admin);
	let counts: ReturnType<typeof audienceCounts> | null = null;
	let problem: string | null = null;
	try {
		counts = audienceCounts(await loadPeople(admin.ctx));
	} catch (error) {
		if (!(error instanceof GatheringError)) throw error;
		problem = error.message;
	}
	const audiences = AUDIENCES.map((value) => {
		const c = counts?.find((a) => a.id === value)?.counts;
		return { value, label: c ? `${audienceLabels[value]} (${c.email} by email, ${c.dm} by DM)` : audienceLabels[value] };
	});
	return [
		actions(go(view, "Back to broadcasts", START)),
		header("New broadcast"),
		...(problem ? [banner(problem, undefined, "alert")] : []),
		{
			type: "form",
			block_id: view.formId("message"),
			fields: [
				selectField("channel", "Send as", CHANNELS.map((value) => ({ value, label: channelLabels[value] })), draft?.channel ?? "email"),
				selectField("audience", "Audience", [...audiences, { value: NOBODY, label: "Nobody: only the people added below" }], draft ? (draft.audience ?? NOBODY) : "invited"),
				textField("extras", "Also include: email addresses, handles or DIDs, one per line", draft?.extras.join("\n"), true),
				{ ...textField("subject", "Subject", draft?.subject), condition: { field: "channel", eq: "email" } },
				textField("body", "Message", draft?.body, true),
			],
			submit: { label: "Review", action_id: "review" },
		},
		note("Emails take light markdown: ## Heading, - item, 1. item, **bold**, _italic_, [label](https://…). DMs take up to 1,000 characters, and links become tappable."),
		note("DMs reach only people who allow messages from anyone or follow the sending account. Set that account up in this plugin's settings."),
	];
}

// ── Review ──

async function recipientsOf(admin: Admin, draft: Draft) {
	const known = await loadPeople(admin.ctx);
	const extras = resolveExtras(draft.extras, known, draft.channel);
	if (!extras.ok) throw GatheringError.badRequest(`Can't send to: ${extras.bad.slice(0, 20).join(", ")}${extras.bad.length > 20 ? "…" : ""}. Edit the message to fix or remove them.`);
	const recipients = recipientsFor(draft.audience, known, extras.recipients, draft.channel);
	if (!recipients.length) throw GatheringError.badRequest(draft.channel === "email" ? "Nobody with an email address to send to." : "Nobody to send to.");
	if (recipients.length > MAX_PEOPLE) throw GatheringError.badRequest(`This version of the plugin can message at most ${MAX_PEOPLE} people at once.`);
	return recipients;
}

async function review(admin: Admin, view: View<State>): Promise<Block[]> {
	const draft = await readDraft(admin);
	if (!draft) return compose(admin, view);
	let count = 0;
	let problem: string | null = null;
	try {
		count = (await recipientsOf(admin, draft)).length;
		if (draft.channel === "dm" && !(await dmConfig(admin.ctx))) problem = "Add the Bluesky DM sender and its app password in this plugin's settings first.";
	} catch (error) {
		if (!(error instanceof GatheringError)) throw error;
		problem = error.message;
	}
	const email = draft.channel === "email";
	const kind = email ? "email" : "Bluesky DM";
	return [
		header(`Review this ${kind}`),
		...(problem ? [banner(problem)] : [note(`Goes to ${people(count)}: ${draft.audience ? audienceLabels[draft.audience].toLowerCase() : "only the people you added"}${draft.audience && draft.extras.length ? ", and those you added" : ""}.`)]),
		...(email ? [{ type: "fields" as const, fields: [{ label: "Subject", value: draft.subject }] }] : []),
		{ type: "code", code: draft.body },
		actions(
			go(view, "Edit", { view: "compose" }),
			...(problem
				? []
				: [button("send", `Send to ${people(count)}`, view.value(`${draft.id}:${count}`), { style: "primary", ...confirm(`Send this ${kind}?`, `It goes to ${people(count)}. You can't take it back.`, "Send", false) })]),
		),
		{
			type: "form",
			block_id: view.formId("test"),
			fields: [textField("to", email ? "Send a test first, to this address" : "Send a test first, to this handle")],
			submit: { label: "Send test", action_id: "test" },
		},
	];
}

// ── History ──

function statusLabel(b: BatchedBroadcast, now: Date): string {
	const progress = progressOf(b, now);
	return progress === "sending" ? "Sending" : progress === "stalled" ? "Stalled" : b.stopped ? "Stopped" : "Finished";
}

async function history(admin: Admin, view: View<State>): Promise<Block[]> {
	const { cursor } = view.state;
	const page = await admin.ctx.storage.broadcasts.query({ orderBy: { createdAt: "desc" }, limit: ROWS, ...(cursor ? { cursor } : {}) });
	return [
		header("Broadcasts"),
		actions(go(view, "New broadcast", { view: "compose" }, "primary")),
		{
			type: "table",
			page_action_id: "go",
			empty_text: "No broadcasts sent yet.",
			columns: [
				{ key: "message", label: "Message" },
				{ key: "channel", label: "Sent as" },
				{ key: "to", label: "People", format: "number" },
				{ key: "status", label: "Status", format: "badge" },
				{ key: "sent", label: "Sent", format: "relative_time" },
				{ key: "open", label: "", format: "element" },
			],
			rows: page.items.map(({ id, data }) => ({
				message: title(data),
				channel: channelLabels[data.channel],
				to: data.recipientCount,
				status: statusLabel(data, new Date(admin.now)),
				sent: data.createdAt,
				open: go(view, "Open", { view: "detail", id }),
			})),
		},
		...pager(view, page),
	];
}

function whyStopped(channel: Channel, code: string): string {
	if (code === "NOT_CONFIGURED") return channel === "email" ? "Stopped: this site has no email provider. Choose one in EmDash's email settings." : "Stopped: the DM account isn't set up in this plugin's settings.";
	if (channel === "dm" && BAD_SESSION.test(code)) return "Stopped: Bluesky refused the DM account. Check its app password in this plugin's settings, and that it was made with “Allow access to your direct messages”.";
	if (code === "STALLED") return "Stopped partway.";
	if (code === "TOO_SLOW") return "Stopped: the service that sends these is answering too slowly.";
	if (code === "NOT_SCHEDULED") return "Not started: the site couldn't schedule it.";
	return `Stopped at ${code}.`;
}

const showLabels: Record<(typeof SHOW)[number], string> = { all: "Everyone", failed: "Failed", pending: "Not yet", sent: "Sent" };

function outcome(row: BroadcastRecipient): string {
	if (row.errorCode === UNCONFIRMED) return "May have arrived";
	return row.status === "sent" ? "Sent" : row.status === "failed" ? "Failed" : "Not yet";
}

async function detail(admin: Admin, view: View<State>): Promise<Block[]> {
	const { id = "", show = "all", from = -1 } = view.state;
	const { broadcasts, broadcastRecipients } = admin.ctx.storage;
	const b = await broadcasts.get(id);
	if (!b) throw GatheringError.notFound("Broadcast not found.");
	const progress = progressOf(b, new Date(admin.now));
	const idle = progress !== "sending";
	const query = {
		where: { broadcastId: id, ...(show === "all" ? {} : { status: show }), order: { gt: from } },
		orderBy: { order: "asc" as const },
		limit: ROWS,
	};
	const count = (status: BroadcastRecipient["status"]) => broadcastRecipients.count({ broadcastId: id, status });
	// Just sent: nothing has gone out, and saving the list left no calls to count with.
	const fresh = !idle && b.batchAt === b.createdAt;
	const [page, sent, failed, pending] = await Promise.all([
		broadcastRecipients.query(query),
		...(fresh ? [0, 0, b.recipientCount] : [count("sent"), count("failed"), count("pending")]),
	] as [ReturnType<typeof broadcastRecipients.query>, Promise<number>, Promise<number>, Promise<number>]);
	const missing = b.recipientCount - sent - failed - pending;
	const last = page.items.at(-1)?.data.order;
	const here: State = { view: "detail", id, show };
	return [
		actions(go(view, "Back to broadcasts", START), go(view, "Refresh", view.state)),
		header(title(b)),
		note(
			progress === "sending"
				? `Sending. A few people are messaged each time the site's scheduler runs, usually once a minute. Refresh to see how it's going.`
				: progress === "stalled"
					? "This stopped partway. Check that the site's scheduled tasks are running, then press Retry."
					: b.stopped
						? `${whyStopped(b.channel, b.stopped)} Retry carries on from there.`
						: "Finished.",
		),
		{ type: "stats", items: [{ label: "Sent", value: sent }, { label: "Failed", value: failed }, { label: "Not yet", value: pending }] },
		...(missing > 0 && idle ? [banner(`${people(missing)} ${missing === 1 ? "isn't" : "aren't"} on the list below and won't get this.`, "Saving the list was interrupted when this was sent. Send them a new broadcast.", "alert")] : []),
		actions(
			...(idle && failed + pending > 0
				? [
						button("retry", "Retry", view.value(id), {
							style: "primary",
							...confirm("Retry this broadcast?", "It goes to everyone it hasn't reached, except anyone marked “May have arrived”.", "Retry", false),
						}),
					]
				: []),
			...SHOW.map((s) => go(view, showLabels[s], { view: "detail", id, show: s }, s === show && !(idle && failed + pending > 0) ? "primary" : undefined)),
		),
		{
			type: "table",
			page_action_id: "go",
			empty_text: "No one here.",
			columns: [
				{ key: "who", label: "Recipient" },
				{ key: "status", label: "Status", format: "badge" },
				{ key: "why", label: "Details" },
				{ key: "again", label: "", format: "element" },
			],
			rows: page.items.map(({ data: r }) => {
				const who = (b.channel === "email" ? r.email : r.handle) ?? r.handle ?? r.email ?? r.did ?? r.key;
				return {
					who,
					status: outcome(r),
					why: r.errorCode ? `${r.errorCode === UNCONFIRMED ? "" : `${r.errorCode}: `}${(r.detail ?? "").slice(0, 300)}`.replace(/: $/, "") : "",
					...(idle && r.errorCode === UNCONFIRMED
						? { again: button("resend", "Send again", view.value(r.key), confirm("Send again?", `${who} may already have this message. Sending again could mean they get it twice.`, "Send again")) }
						: {}),
				};
			}),
		},
		...(from >= 0 || page.hasMore
			? [actions(...(from >= 0 ? [go(view, "First page", here)] : []), ...(page.hasMore && last !== undefined ? [go(view, "Next page", { ...here, from: last })] : []))]
			: []),
		{ type: "accordion", label: "Message", blocks: [{ type: "code", code: b.body }] },
	];
}

export const broadcastsPage: Page<State> = {
	min: ADMIN,
	what: "send broadcasts",
	state,
	start: START,
	actions: {
		async review(admin, _s, { values }) {
			const message = readMessage(values);
			check(message);
			const { id, ...last } = (await readDraft(admin)) ?? { id: crypto.randomUUID() };
			const same = MESSAGE.every((k) => JSON.stringify(message[k]) === JSON.stringify((last as Partial<Draft>)[k]));
			// The same message keeps its id: a send that failed partway may already have saved it under that one.
			if (!same) await admin.kv.set(draftKey(admin), { id: crypto.randomUUID(), ...message } satisfies Draft);
			return { state: { view: "review" } };
		},
		async test(admin, _s, { values }) {
			const draft = await readDraft(admin);
			if (!draft) throw GatheringError.conflict("There's no message to test. Write it again.");
			const to = str(values, "to");
			if (!to) throw GatheringError.badRequest("Enter who the test goes to.");
			const { channel, subject, body } = draft;
			const res = await createBroadcastHandlers().test({ ...admin.ctx, ...(admin.ctx.http ? { http: limited(admin.ctx.http) } : {}), input: { channel, to, subject, body } } as unknown as RouteContext);
			return { done: res.message };
		},
		async send(admin, _s, { arg }) {
			const [id = "", count] = arg.split(":");
			const sent = { state: { view: "detail", id } as State, done: "That broadcast was already sent." };
			const draft = await readDraft(admin);
			if (draft?.id !== id) {
				if (id && (await admin.ctx.storage.broadcasts.exists(id))) return sent;
				throw GatheringError.conflict("The message changed since you reviewed it, so nothing was sent. Check it and send again.");
			}
			const recipients = await recipientsOf(admin, draft);
			if (String(recipients.length) !== count) throw GatheringError.conflict("The number of people it goes to just changed, so nothing was sent. Check it and send again.");
			if (draft.channel === "dm") await requireDm(admin.ctx, new Date(admin.now));
			const fresh = await sendBroadcast(admin.ctx, { ...draft, recipients, sentBy: admin.user }, new Date(admin.now));
			await admin.kv.set(draftKey(admin), null);
			return fresh ? { ...sent, done: `Sending to ${people(recipients.length)}. The first messages go out within about a minute.` } : sent;
		},
		async retry(admin, _s, { arg }) {
			const b = await admin.ctx.storage.broadcasts.get(arg);
			if (b?.channel === "dm") await requireDm(admin.ctx, new Date(admin.now));
			await retryBroadcast(admin.ctx, arg, new Date(admin.now));
			return { done: "Retrying. The first messages go out within about a minute." };
		},
		async resend(admin, s, { arg }) {
			await resendTo(admin.ctx, s.id ?? "", arg, new Date(admin.now));
			return { done: "Sending again to that person within about a minute." };
		},
	},
	async render(admin, view) {
		if (view.state.view === "compose") return compose(admin, view);
		if (view.state.view === "review") return review(admin, view);
		if (view.state.view === "detail") return detail(admin, view);
		return history(admin, view);
	},
};
