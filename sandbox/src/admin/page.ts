import type { KVAccess, StorageCollection } from "emdash";
import type { GenericSchema } from "valibot";

import { EDITOR_ROLE } from "../../../src/identity.js";
import type { Featured, Invite, Photo, Registration, Section, StoredForm, WaitlistEntry } from "../../../src/storage.js";
import type { BroadcastContext } from "../broadcasts.js";
import type { ImportContext } from "../photo-import.js";
import { actions, type Block, button, type FormField, type MenuElement } from "./blocks.js";

/** EmDash's Admin role level. */
export const ADMIN = 50;
export const EDITOR = EDITOR_ROLE;

/** Rows in one list. A row with two buttons is about 27 of the 2,000 nodes a response may hold. */
export const ROWS = 50;
/** Rows in a list with more buttons than that. */
export const BUSY_ROWS = 25;

/** What a page reads and writes. */
export interface Admin {
	storage: {
		invites: StorageCollection<Invite>;
		waitlist: StorageCollection<WaitlistEntry>;
		forms: StorageCollection<StoredForm>;
		registrations: StorageCollection<Registration>;
		sections: StorageCollection<Section>;
		photos: StorageCollection<Photo>;
		featured: StorageCollection<Featured>;
	};
	kv: Pick<KVAccess, "get" | "set">;
	now: string;
	/** The organizer's EmDash user id. */
	user: string;
	/** Everything else a plugin gets, with storage under the shared names. */
	ctx: BroadcastContext & ImportContext;
}

/** A submitted form's values. Untrusted: read them with `str` and friends. */
export type Values = Record<string, unknown>;
export const str = (values: Values, key: string) => (typeof values[key] === "string" ? values[key] : "").trim();

export interface ActionInput {
	/** What the pressed button carries, e.g. a row's id. */
	arg: string;
	values: Values;
}

/** Where to go next, and what to say about it. Refuse by throwing a `GatheringError`. */
export interface Outcome<S> {
	state?: S;
	done?: string;
}

export interface View<S> {
	state: S;
	/** The form that was just refused, with what the organizer typed; it's shown again as it was. */
	refused: { form: string; values: Values } | null;
	/** A form's `block_id`. EmDash keeps what's typed in a form for as long as this stays the same. */
	formId(form: string, state?: S): string;
	/** A button's value: this page's state, plus an argument. */
	value(arg?: string, state?: S): string;
}

export interface Page<S> {
	/** Lowest role that may see or do anything here. */
	min: number;
	/** Completes "Only Admins can …". */
	what: string;
	state: GenericSchema<unknown, S>;
	start: S;
	actions: Record<string, (admin: Admin, state: S, input: ActionInput) => Promise<Outcome<S>>>;
	render(admin: Admin, view: View<S>): Promise<Block[]>;
}

/** Go to the state the button carries. Every page has this action. */
export const GO = "go";
export const go = <S>(view: View<S>, label: string, state: S, style?: "primary") => button(GO, label, view.value("", state), style ? { style } : {});

/** A form, named for the action it submits. `state` is where it's submitted from, when that's not this view. */
export const formBlock = <S>(view: View<S>, action_id: string, label: string, fields: FormField[], state?: S): Block => ({
	type: "form",
	block_id: view.formId(action_id, state),
	fields,
	submit: { label, action_id },
});

/** A row's "Move" menu. Nothing when it has nowhere to go. */
export function moveMenu<S>(view: View<S>, id: string, can: { up: boolean; down: boolean }): { move?: MenuElement } {
	const items = [...(can.up ? [{ label: "Up", value: view.value(`up ${id}`) }] : []), ...(can.down ? [{ label: "Down", value: view.value(`down ${id}`) }] : [])];
	return items.length ? { move: { type: "menu", action_id: "move", label: "Move", items } } : {};
}
/** What a pressed "Move" menu item says. */
export const moved = (arg: string) => ({ direction: arg.startsWith("up ") ? ("up" as const) : ("down" as const), id: arg.slice(arg.indexOf(" ") + 1) });

/** Buttons for a list read one page at a time, or nothing when it all fits. */
export function pager<S extends { cursor?: string | undefined }>(view: View<S>, page: { hasMore: boolean; cursor?: string | undefined }): Block[] {
	const { cursor, ...first } = view.state;
	const elements = [
		...(cursor ? [go(view, "First page", first as S)] : []),
		...(page.hasMore && page.cursor ? [go(view, "Next page", { ...view.state, cursor: page.cursor })] : []),
	];
	return elements.length ? [actions(...elements)] : [];
}
