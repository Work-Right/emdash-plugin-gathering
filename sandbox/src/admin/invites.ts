import * as v from "valibot";

import { GatheringError } from "../../../src/errors.js";
import { addInvitesBatch, parseEntries, removeInvite } from "../../../src/invites.js";
import { object } from "../../../src/validation.js";
import { promoteWaitlistEntry, removeWaitlistEntry } from "../../../src/waitlist.js";
import { actions, type Block, button, confirm, header, note, textField } from "./blocks.js";
import { ADMIN, type Admin, go, type Page, pager, ROWS, str, type View } from "./page.js";

/** Each invite added is one database write behind a single storage call. */
export const ADD_MAX = 200;

const LISTS = {
	allow: { label: "Allowlist", add: "Add to allowlist", empty: "No one on the allowlist yet." },
	latePass: { label: "Late passes", add: "Add late passes", empty: "No late passes yet." },
} as const;

const state = object({ list: v.picklist(["allow", "latePass", "waitlist"]), cursor: v.optional(v.string()) });
type State = v.InferOutput<typeof state>;

const kindOf = (s: State) => {
	if (s.list === "waitlist") throw GatheringError.badRequest("Open the allowlist or late passes first.");
	return s.list;
};

async function invites(admin: Admin, view: View<State>, kind: "allow" | "latePass"): Promise<Block[]> {
	const { cursor } = view.state;
	const page = await admin.storage.invites.query({ where: { kind }, orderBy: { handle: "asc" }, limit: ROWS, ...(cursor ? { cursor } : {}) });
	const list = LISTS[kind];
	return [
		{
			type: "form",
			block_id: view.formId("add"),
			fields: [textField("entries", `Handles or DIDs, one per line (up to ${ADD_MAX} at a time)`, "", true)],
			submit: { label: list.add, action_id: "add" },
		},
		{
			type: "table",
			page_action_id: "go",
			empty_text: list.empty,
			columns: [
				{ key: "handle", label: "Handle" },
				{ key: "did", label: "DID", format: "code" },
				{ key: "added", label: "Added", format: "relative_time" },
				{ key: "remove", label: "", format: "element" },
			],
			rows: page.items.map(({ id, data }) => ({
				handle: data.handle ?? "—",
				did: data.did ?? "Not signed in yet",
				added: data.createdAt,
				remove: button("remove", "Remove", view.value(id), confirm("Remove this invite?", `Remove ${data.handle ?? data.did ?? id} from the ${list.label.toLowerCase()}?`, "Remove")),
			})),
		},
		...pager(view, page),
	];
}

async function waitlist(admin: Admin, view: View<State>): Promise<Block[]> {
	const { cursor } = view.state;
	const coll = admin.storage.waitlist;
	const [page, waiting, promoted] = await Promise.all([
		coll.query({ orderBy: { createdAt: "asc" }, limit: ROWS, ...(cursor ? { cursor } : {}) }),
		coll.count({ status: "waiting" }),
		coll.count({ status: "promoted" }),
	]);
	return [
		note(waiting + promoted ? `${waiting} waiting · ${promoted} promoted` : "Signed-in guests without an invite can ask to join from the site."),
		{
			type: "table",
			page_action_id: "go",
			empty_text: "No one on the waitlist yet.",
			columns: [
				{ key: "who", label: "Handle" },
				{ key: "email", label: "Email" },
				{ key: "status", label: "Status", format: "badge" },
				{ key: "joined", label: "Joined", format: "relative_time" },
				{ key: "promote", label: "", format: "element" },
				{ key: "remove", label: "", format: "element" },
			],
			rows: page.items.map(({ id, data }) => {
				const who = data.handle ?? data.did;
				return {
					who,
					email: data.email,
					status: data.status === "waiting" ? "Waiting" : "Promoted",
					joined: data.createdAt,
					...(data.status === "waiting"
						? { promote: button("promote", "Promote", view.value(id), confirm("Promote this guest?", `${who} will be added to the allowlist and can register.`, "Promote", false)) }
						: {}),
					remove: button("unlist", "Remove", view.value(id), confirm("Remove from the waitlist?", `Remove ${who} from the waitlist? Any invite they hold stays.`, "Remove")),
				};
			}),
		},
		...pager(view, page),
	];
}

export const invitesPage: Page<State> = {
	min: ADMIN,
	what: "manage invites",
	state,
	start: { list: "allow" },
	actions: {
		async add(admin, s, { values }) {
			const kind = kindOf(s);
			const entries = parseEntries(str(values, "entries"));
			if (!entries.length) throw GatheringError.badRequest("Enter at least one handle or DID.");
			if (entries.length > ADD_MAX) throw GatheringError.badRequest(`Add at most ${ADD_MAX} at a time. That was ${entries.length}, and none were added.`);
			const { added, skipped } = await addInvitesBatch(admin.storage.invites, kind, entries, admin.now);
			const names = skipped.slice(0, 10).join(", ") + (skipped.length > 10 ? "…" : "");
			return {
				state: { list: kind },
				done: `Added ${added.length}.${skipped.length ? ` Skipped ${skipped.length} (already listed, or not a handle or DID): ${names}` : ""}`,
			};
		},
		async remove(admin, _s, { arg }) {
			if (!(await removeInvite(admin.storage.invites, arg))) throw GatheringError.notFound("That invite was already removed.");
			return { done: "Invite removed." };
		},
		async promote(admin, _s, { arg }) {
			const res = await promoteWaitlistEntry(admin.storage, arg, admin.now);
			if (!res) throw GatheringError.notFound("They're no longer on the waitlist.");
			const who = res.entry.handle ?? res.entry.did;
			return { done: res.invite === "added" ? `Promoted ${who}: added to the allowlist.` : `Promoted ${who}: they already had an invite.` };
		},
		async unlist(admin, _s, { arg }) {
			if (!(await removeWaitlistEntry(admin.storage.waitlist, arg))) throw GatheringError.notFound("They're no longer on the waitlist.");
			return { done: "Removed from the waitlist." };
		},
	},
	async render(admin, view) {
		const { list } = view.state;
		const tab = (to: State["list"], label: string) => go(view, label, { list: to }, to === list ? "primary" : undefined);
		return [
			header(list === "waitlist" ? "Waitlist" : LISTS[list].label),
			note(
				"Who can register. A handle invite matches the handle Bluesky has verified, and is tied to that account when its owner first signs in. A late pass lets one person register after the deadline.",
			),
			actions(tab("allow", "Allowlist"), tab("latePass", "Late passes"), tab("waitlist", "Waitlist")),
			...(list === "waitlist" ? await waitlist(admin, view) : await invites(admin, view, list)),
		];
	},
};
