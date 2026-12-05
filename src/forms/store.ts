import type { KVAccess, StorageCollection } from "emdash";
import { PluginRouteError } from "emdash";

import { queryAll, type StoredForm } from "../storage.js";
import type { FormDefinition } from "./types.js";

/** KV key holding the id of the single active registration form. */
export const ACTIVE_FORM_KEY = "state:activeFormId";

type Kv = Pick<KVAccess, "get" | "set">;

function isUniqueViolation(error: unknown): boolean {
	return error instanceof Error && /unique/i.test(error.message);
}

async function slugTaken(coll: StorageCollection<StoredForm>, slug: string, exceptId: string | null) {
	const page = await coll.query({ where: { slug }, limit: 2 });
	return page.items.some((i) => i.id !== exceptId);
}

/**
 * Create (`id` null) or update a definition. Updates are optimistic and
 * must pass the revision they read: a stale one is a 409, a missing one a
 * 400 (otherwise two organizers would silently overwrite each other). The
 * caller must already have validated `def` with `parseFormDefinition`.
 */
export async function saveForm(
	coll: StorageCollection<StoredForm>,
	id: string | null,
	def: FormDefinition,
	now: string,
	expectedRevision: string | null = null,
): Promise<{ id: string; revision: string }> {
	if (await slugTaken(coll, def.slug, id)) throw PluginRouteError.conflict("Slug already in use.");

	let formId: string;
	let next: StoredForm;
	let expected: string | null;
	if (id === null) {
		formId = crypto.randomUUID();
		next = { ...def, status: "draft", version: 1, createdAt: now, updatedAt: now };
		expected = null;
	} else {
		const current = await coll.getVersioned(id);
		if (!current) throw PluginRouteError.notFound("Form not found.");
		if (expectedRevision === null) {
			throw PluginRouteError.badRequest("Pass the revision you're editing (from forms/get).");
		}
		formId = id;
		next = {
			...def,
			status: current.value.status,
			version: current.value.version + 1,
			createdAt: current.value.createdAt,
			updatedAt: now,
		};
		expected = expectedRevision;
	}

	try {
		const res = await coll.compareAndSet(formId, expected, next);
		if (!res.applied) throw PluginRouteError.conflict("This form changed since you opened it.");
		return { id: formId, revision: res.revision };
	} catch (error) {
		if (isUniqueViolation(error)) throw PluginRouteError.conflict("Slug already in use.");
		throw error;
	}
}

export async function getForm(
	coll: StorageCollection<StoredForm>,
	id: string,
): Promise<{ id: string; form: StoredForm; revision: string } | null> {
	const v = await coll.getVersioned(id);
	return v ? { id, form: v.value, revision: v.revision } : null;
}

export async function listForms(
	coll: StorageCollection<StoredForm>,
): Promise<Array<{ id: string; form: StoredForm }>> {
	const rows = await queryAll(coll, { orderBy: { updatedAt: "desc" } });
	return rows.map(({ id, data }) => ({ id, form: data }));
}

/** Make `id` the active registration form; the previously active one closes. */
export async function activateForm(
	coll: StorageCollection<StoredForm>,
	kv: Kv,
	id: string,
	now: string,
): Promise<void> {
	if (!(await coll.exists(id))) throw PluginRouteError.notFound("Form not found.");
	const previous = await kv.get<string>(ACTIVE_FORM_KEY);
	if (previous && previous !== id) {
		await coll.updateIf(previous, { where: {}, set: { status: "closed", updatedAt: now } });
	}
	const activated = await coll.updateIf(id, { where: {}, set: { status: "active", updatedAt: now } });
	if (!activated.applied) throw PluginRouteError.notFound("Form not found.");
	await kv.set(ACTIVE_FORM_KEY, id);
}

export async function getActiveForm(
	coll: StorageCollection<StoredForm>,
	kv: Kv,
): Promise<{ id: string; form: StoredForm } | null> {
	const id = await kv.get<string>(ACTIVE_FORM_KEY);
	if (!id) return null;
	const form = await coll.get(id);
	return form && form.status === "active" ? { id, form } : null;
}
