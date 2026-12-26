import * as v from "valibot";

import { GatheringError } from "../../../src/errors.js";
import { BLURB_MAX, moveFeatured, setFeatured } from "../../../src/site/featured.js";
import type { Registration } from "../../../src/storage.js";
import { object } from "../../../src/validation.js";
import { CAPS } from "../caps.js";
import { actions, type Block, button, col, header, note, slot, table, textField } from "./blocks.js";
import { ADMIN, type Admin, BUSY_ROWS, formBlock, go, moved, moveMenu, type Page, pager, ROWS, str, type View } from "./page.js";

const state = object({
	view: v.picklist(["shown", "add", "blurb"]),
	cursor: v.optional(v.string()),
	did: v.optional(v.string()),
});
type State = v.InferOutput<typeof state>;

function person(did: string, r: Registration | null | undefined) {
	const name = typeof r?.answers.name === "string" ? r.answers.name.trim().slice(0, 200) : "";
	return { name: name || r?.handle || did, handle: r?.handle ?? "—" };
}

async function shown(admin: Admin, view: View<State>): Promise<Block[]> {
	const { cursor } = view.state;
	const page = await admin.storage.featured.query({ where: { shown: true }, orderBy: { position: "asc" }, limit: BUSY_ROWS, ...(cursor ? { cursor } : {}) });
	const people = await admin.storage.registrations.getMany(page.items.map((r) => r.id));
	return [
		note("Each card shows the person's Bluesky profile and your blurb. Someone without a verified Bluesky handle won't appear, and anyone who later declines drops off on their own."),
		actions(go(view, "Add people", { view: "add" }, "primary")),
		table(
			"No one is on the site yet.",
			[
				col("name", "Name"),
				col("handle", "Handle"),
				col("status", "Status", "badge"),
				col("blurb", "Blurb"),
				slot("edit"),
				slot("move"),
				slot("hide"),
			],
			page.items.map(({ id, data }, i) => {
				const confirmed = people.get(id)?.status === "confirmed";
				return {
					...person(id, people.get(id)),
					status: confirmed ? "On the site" : "Hidden: no longer coming",
					blurb: data.blurb || "—",
					...(confirmed
						? {
								edit: go(view, "Blurb", { view: "blurb", did: id }),
								...moveMenu(view, id, { up: i > 0 || !!cursor, down: i < page.items.length - 1 || page.hasMore }),
							}
						: {}),
					hide: button("hide", "Remove", view.value(id)),
				};
			}),
		),
		...pager(view, page),
	];
}

async function add(admin: Admin, view: View<State>): Promise<Block[]> {
	const { cursor } = view.state;
	const page = await admin.storage.registrations.query({ where: { status: "confirmed" }, orderBy: { updatedAt: "desc" }, limit: ROWS, ...(cursor ? { cursor } : {}) });
	const cards = await admin.storage.featured.getMany(page.items.map((r) => r.id));
	return [
		note("Confirmed registrants, latest first."),
		actions(go(view, "Back", { view: "shown" })),
		table(
			"No confirmed registrants yet.",
			[
				col("name", "Name"),
				col("handle", "Handle"),
				slot("show"),
			],
			page.items.map(({ id, data }) => ({
				...person(id, data),
				show: cards.get(id)?.shown ? button("hide", "Remove from the site", view.value(id)) : button("show", "Show on the site", view.value(id), { style: "primary" }),
			})),
		),
		...pager(view, page),
	];
}

async function blurb(admin: Admin, view: View<State>): Promise<Block[]> {
	const { did } = view.state;
	const [card, registration] = did ? await Promise.all([admin.storage.featured.get(did), admin.storage.registrations.get(did)]) : [];
	if (!card || !registration) throw GatheringError.notFound("They no longer have a card.");
	return [
		header(person(did!, registration).name),
		actions(go(view, "Back", { view: "shown" })),
		formBlock(view, "saveBlurb", "Save blurb", [textField("blurb", `What they're building, in one line (up to ${BLURB_MAX} characters)`, card.blurb)]),
	];
}

const VIEWS = { shown, add, blurb };

export const whosComingPage: Page<State> = {
	min: ADMIN,
	what: "curate who's coming",
	state,
	start: { view: "shown" },
	actions: {
		async show(admin, _s, { arg }) {
			const { featured } = admin.storage;
			if (!(await featured.get(arg))?.shown && (await featured.count({ shown: true })) >= CAPS.cards) {
				throw GatheringError.badRequest(`The site can show ${CAPS.cards} people, and yours is full. Remove someone first.`);
			}
			const set = await setFeatured(admin.storage, arg, { shown: true }, admin.now);
			if (!set.ok) throw GatheringError.badRequest(set.error);
			return { done: "Added to the site." };
		},
		async hide(admin, _s, { arg }) {
			// Not setFeatured: it only takes confirmed people, and someone who has declined must be removable too.
			await admin.storage.featured.updateIf(arg, { where: {}, set: { shown: false, updatedAt: admin.now } });
			return { done: "Removed from the site. Their blurb is kept." };
		},
		async move(admin, _s, { arg }) {
			const { direction, id } = moved(arg);
			if (!(await moveFeatured(admin.storage, id, direction))) throw GatheringError.conflict("That can't move any further.");
			return { done: `Moved ${direction}.` };
		},
		async saveBlurb(admin, s, { values }) {
			const set = await setFeatured(admin.storage, s.did ?? "", { blurb: str(values, "blurb") }, admin.now);
			if (!set.ok) throw GatheringError.badRequest(set.error);
			return { state: { view: "shown" }, done: "Blurb saved." };
		},
	},
	async render(admin, view) {
		return [header("Who's coming"), ...(await VIEWS[view.state.view](admin, view))];
	},
};
