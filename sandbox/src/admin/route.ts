import type { PluginContext, SandboxedRouteContext } from "emdash/plugin";
import * as v from "valibot";

import { GatheringError } from "../../../src/errors.js";
import { object, record } from "../../../src/validation.js";
import { sandboxStorage } from "../route.js";
import { actionName, banner, type Block, type BlockResponse, fits } from "./blocks.js";
import { broadcastsPage } from "./broadcasts.js";
import { contentPage } from "./content.js";
import { formPage } from "./form.js";
import { invitesPage } from "./invites.js";
import { ADMIN, type Admin, GO, type Outcome, type Page, type Values, type View } from "./page.js";
import { registrationsPage, registrationsWidget } from "./registrations.js";
import { whosComingPage } from "./whos-coming.js";

/** Every admin page and widget, by the name EmDash sends. */
export const PAGES: Record<string, Page<any>> = {
	"/invites": invitesPage,
	"/registrations": registrationsPage,
	"/form": formPage,
	"/broadcasts": broadcastsPage,
	"/content": contentPage,
	"/whos-coming": whosComingPage,
	"widget:registrations": registrationsWidget,
};

const text = v.optional(v.string());
const interaction = object({
	type: v.picklist(["page_load", "block_action", "form_submit"]),
	page: v.string(),
	action_id: text,
	block_id: text,
	value: v.optional(v.unknown()),
	values: v.optional(record),
});
/** What a button's value or a form's block_id carries. */
const carried = object({ s: v.unknown(), a: text, f: text });

const GENERIC = "Something went wrong. Try again.";
const STALE = "This page was out of date, so nothing was changed. Try again.";

const own = <T>(map: Record<string, T>, key: string | undefined): T | undefined => (key !== undefined && Object.hasOwn(map, key) ? map[key] : undefined);

function unpack(raw: unknown) {
	try {
		const parsed = v.safeParse(carried, typeof raw === "string" ? JSON.parse(raw) : null);
		return parsed.success ? parsed.output : null;
	} catch {
		return null;
	}
}

/** The messages worth showing for a refusal: each form issue, or the refusal itself. */
function reasons(error: GatheringError): string {
	const issues = (error.details as { issues?: Array<{ message: string }> } | undefined)?.issues;
	return issues?.length ? issues.map((i) => i.message).join(" ") : error.message;
}

/**
 * The one route behind every admin page and widget. EmDash checks only the
 * route's own permission, which has to suit the page with the lowest one, so
 * the role each page needs is checked here, before anything is read.
 */
export async function adminRoute(route: SandboxedRouteContext, ctx: PluginContext): Promise<BlockResponse> {
	const parsed = v.safeParse(interaction, route.input);
	const input = parsed.success ? parsed.output : null;
	const page = own(PAGES, input?.page);
	if (!input || !page) return { blocks: [banner("There's no such page.")] };
	const role = route.user?.role;
	if (typeof role !== "number" || role < page.min) {
		return { blocks: [banner(`Only ${page.min >= ADMIN ? "Admins" : "Editors and Admins"} can ${page.what}.`, undefined, "alert")] };
	}

	const shared = { ...ctx, storage: sandboxStorage(ctx.storage) } as unknown as Admin["ctx"];
	const admin: Admin = {
		storage: shared.storage as unknown as Admin["storage"],
		kv: ctx.kv as unknown as Admin["kv"],
		now: new Date().toISOString(),
		user: route.user!.id,
		ctx: shared,
	};
	let state: unknown = page.start;
	let done: string | undefined;
	let problem: string | undefined;
	let refused: { id: string; form: string; values: Values } | null = null;

	const explain = (error: unknown) => {
		if (error instanceof GatheringError) return reasons(error);
		ctx.log.error("admin page failed", { page: input.page, action: input.action_id ?? null, error: String(error) });
		return GENERIC;
	};

	if (input.type !== "page_load") {
		const submitted = input.type === "form_submit";
		const from = unpack(submitted ? input.block_id : input.value);
		const known = v.safeParse(page.state, from?.s);
		const name = input.action_id && actionName(input.action_id);
		const run = name === GO ? async () => ({}) : own(page.actions, name);
		if (!from || !known.success || !run) problem = STALE;
		else {
			state = known.output;
			const values = submitted ? (input.values ?? {}) : {};
			try {
				const outcome: Outcome<unknown> = await run(admin, state, { arg: from.a ?? "", values });
				state = outcome.state ?? state;
				done = outcome.done;
			} catch (error) {
				problem = explain(error);
				if (submitted) refused = { id: input.block_id!, form: from.f ?? "", values };
			}
		}
	}

	/** New for every answer, so a saved form starts afresh; a refused one keeps its id, and what was typed. */
	const nonce = crypto.randomUUID().slice(0, 8);
	const render = (at: unknown): Promise<Block[]> => {
		const view: View<unknown> = {
			state: at,
			refused,
			formId: (form, to = at) => (refused?.form === form ? refused.id : JSON.stringify({ s: to, f: form, n: nonce })),
			value: (arg = "", to = at) => JSON.stringify({ s: to, a: arg }),
		};
		return page.render(admin, view);
	};

	let blocks: Block[];
	try {
		blocks = await render(state);
	} catch (error) {
		// Say why this view can't be shown, on the page's first view if that still works.
		problem ??= explain(error);
		refused = null;
		blocks = state === page.start ? [] : await render(page.start).catch((again: unknown) => (explain(again), []));
	}

	const response: BlockResponse = {
		blocks: problem ? [banner(problem), ...blocks] : blocks,
		...(problem ? { toast: { message: problem.slice(0, 200), type: "error" } } : done ? { toast: { message: done.slice(0, 500), type: "success" } } : {}),
	};
	if (fits(response)) return response;
	ctx.log.error("admin page too large", { page: input.page });
	return { blocks: [banner("There's too much here to show on one page.", "Go back to the start of this page by reloading it.")] };
}
