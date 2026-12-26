import type { KVAccess, StorageCollection } from "emdash";
import type { GenericSchema } from "valibot";

import type { Invite, Registration, StoredForm, WaitlistEntry } from "../../../src/storage.js";
import type { BroadcastContext } from "../broadcasts.js";
import { actions, type Block, button } from "./blocks.js";

/** EmDash's Admin role level. */
export const ADMIN = 50;

/** Rows in one list. A row with two buttons is about 27 of the 2,000 nodes a response may hold. */
export const ROWS = 50;

/** What a page reads and writes. */
export interface Admin {
	storage: {
		invites: StorageCollection<Invite>;
		waitlist: StorageCollection<WaitlistEntry>;
		forms: StorageCollection<StoredForm>;
		registrations: StorageCollection<Registration>;
	};
	kv: Pick<KVAccess, "get" | "set">;
	now: string;
	/** The organizer's EmDash user id. */
	user: string;
	/** Everything else a plugin gets, with storage under the shared names. */
	ctx: BroadcastContext;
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

/** Buttons for a list read one page at a time, or nothing when it all fits. */
export function pager<S extends { cursor?: string | undefined }>(view: View<S>, page: { hasMore: boolean; cursor?: string | undefined }): Block[] {
	const { cursor, ...first } = view.state;
	const elements = [
		...(cursor ? [go(view, "First page", first as S)] : []),
		...(page.hasMore && page.cursor ? [go(view, "Next page", { ...view.state, cursor: page.cursor })] : []),
	];
	return elements.length ? [actions(...elements)] : [];
}
