import type { ActionElement, Block, BlockResponse, ButtonElement, FormField, MenuElement, TableBlock, TableColumn } from "@emdash-cms/blocks/server";

/** Block Kit builders. EmDash's own live in a package too big to bundle, so only its types are used. */

export type { ActionElement, Block, BlockResponse, FormField, MenuElement };
export type Option = { label: string; value: string };

export const header = (text: string): Block => ({ type: "header", text });
export const note = (text: string): Block => ({ type: "context", text });
/** EmDash tells the elements of a row apart by `action_id`, so ones that do the same thing are numbered. */
export const actions = (...elements: ActionElement[]): Block => ({
	type: "actions",
	elements: elements.map((el, i) => ("action_id" in el && elements.slice(0, i).some((e) => "action_id" in e && e.action_id === el.action_id) ? { ...el, action_id: `${el.action_id}#${i}` } : el)),
});
/** The action behind an `action_id` that `actions` may have numbered. */
export const actionName = (action_id: string) => action_id.replace(/#\d+$/, "");
export const banner = (title: string, description?: string, variant: "error" | "alert" = "error"): Block => ({
	type: "banner",
	variant,
	title,
	...(description ? { description } : {}),
});

export const button = (action_id: string, label: string, value: string, more: Pick<ButtonElement, "style" | "confirm"> = {}): ButtonElement => ({
	type: "button",
	action_id,
	label,
	value,
	...more,
});

export const col = (key: string, label: string, format?: TableColumn["format"]): TableColumn => ({ key, label, ...(format ? { format } : {}) });
/** A column of buttons. */
export const slot = (key: string) => col(key, "", "element");
export const table = (empty_text: string, columns: TableColumn[], rows: TableBlock["rows"]): Block => ({ type: "table", page_action_id: "go", empty_text, columns, rows });

/** A question before something that can't be undone from here. */
export const confirm = (title: string, text: string, yes: string, danger = true): Pick<ButtonElement, "confirm"> => ({
	confirm: { title, text, confirm: yes, deny: "Cancel", ...(danger ? { style: "danger" as const } : {}) },
});

export const textField = (action_id: string, label: string, initial_value = "", multiline = false): FormField => ({
	type: "text_input",
	action_id,
	label,
	initial_value,
	...(multiline ? { multiline } : {}),
});
export const numberField = (action_id: string, label: string, initial_value?: number): FormField => ({
	type: "number_input",
	action_id,
	label,
	...(initial_value === undefined ? {} : { initial_value }),
});
export const toggleField = (action_id: string, label: string, initial_value: boolean): FormField => ({ type: "toggle", action_id, label, initial_value });
/** `initial` must be one of the options: EmDash refuses the whole page otherwise. */
export const selectField = (action_id: string, label: string, options: Option[], initial: string): FormField => ({
	type: "select",
	action_id,
	label,
	options,
	initial_value: options.some((o) => o.value === initial) ? initial : (options[0]?.value ?? ""),
});

const encoder = new TextEncoder();
export const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

/** Values in a response, counted the way EmDash counts them. */
export function countNodes(value: unknown): number {
	if (typeof value !== "object" || value === null) return 1;
	return Object.values(value).reduce<number>((sum, v) => sum + countNodes(v), 1);
}

/** EmDash's caps on one Block Kit response. Past any of them the organizer sees an error instead of the page. */
export const LIMITS = { nodes: 2000, bytes: 256 * 1024, stringBytes: 64 * 1024 };
const longString = (value: unknown): boolean =>
	typeof value === "string" ? jsonBytes(value) > LIMITS.stringBytes : typeof value === "object" && value !== null && Object.values(value).some(longString);
export const fits = (response: BlockResponse) => countNodes(response) <= LIMITS.nodes && jsonBytes(response) <= LIMITS.bytes && !longString(response);
