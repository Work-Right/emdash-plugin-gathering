import { describe, expect, it } from "vitest";

import { activateForm, getActiveForm, getForm, listForms, saveForm } from "../src/forms/store.js";
import type { FormDefinition } from "../src/forms/types.js";
import type { StoredForm } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";
import { fakeKv } from "./fixtures.js";

const def = (slug = "registration"): FormDefinition => ({
	name: "Registration",
	slug,
	pages: [{ fields: [{ id: "n", type: "text", label: "Name", name: "name", required: true, width: "full" }] }],
	settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
});

function setup() {
	return { coll: createFakeCollection<StoredForm>({ uniqueIndexes: ["slug"] }), kv: fakeKv() };
}

describe("saveForm", () => {
	it("creates a draft at version 1, then bumps the version on update", async () => {
		const { coll } = setup();
		const created = await saveForm(coll, null, def(), "t1");
		const first = await getForm(coll, created.id);
		expect(first!.form).toMatchObject({ status: "draft", version: 1, createdAt: "t1", updatedAt: "t1" });

		await saveForm(coll, created.id, { ...def(), name: "Renamed" }, "t2", first!.revision);
		const second = await getForm(coll, created.id);
		expect(second!.form).toMatchObject({ name: "Renamed", status: "draft", version: 2, createdAt: "t1", updatedAt: "t2" });
	});

	it("rejects a stale revision with a conflict", async () => {
		const { coll } = setup();
		const { id } = await saveForm(coll, null, def(), "t1");
		const stale = (await getForm(coll, id))!.revision;
		await saveForm(coll, id, def(), "t2", stale);
		await expect(saveForm(coll, id, def(), "t3", stale)).rejects.toMatchObject({ status: 409 });
		// An update must say which revision it edited; no silent last-write-wins.
		await expect(saveForm(coll, id, def(), "t4", null)).rejects.toMatchObject({ status: 400 });
	});

	it("rejects a slug already used by another form", async () => {
		const { coll } = setup();
		await saveForm(coll, null, def("a"), "t1");
		await expect(saveForm(coll, null, def("a"), "t2")).rejects.toMatchObject({
			status: 409,
			message: "Slug already in use.",
		});
	});

	it("404s an update to an unknown form", async () => {
		const { coll } = setup();
		await expect(saveForm(coll, "nope", def(), "t1", null)).rejects.toMatchObject({ status: 404 });
	});
});

describe("activateForm / getActiveForm", () => {
	it("has no active form until one is activated", async () => {
		const { coll, kv } = setup();
		expect(await getActiveForm(coll, kv)).toBeNull();
	});

	it("activates one form and closes the previous one", async () => {
		const { coll, kv } = setup();
		const a = await saveForm(coll, null, def("a"), "t1");
		const b = await saveForm(coll, null, def("b"), "t1");
		await activateForm(coll, kv, a.id, "t2");
		expect((await getActiveForm(coll, kv))!.id).toBe(a.id);
		await activateForm(coll, kv, b.id, "t3");
		expect((await getActiveForm(coll, kv))!.id).toBe(b.id);
		expect((await getForm(coll, a.id))!.form.status).toBe("closed");
		expect((await getForm(coll, b.id))!.form.status).toBe("active");
		expect((await listForms(coll)).map((f) => f.form.slug).sort()).toEqual(["a", "b"]);
	});

	it("404s an unknown form", async () => {
		const { coll, kv } = setup();
		await expect(activateForm(coll, kv, "nope", "t")).rejects.toMatchObject({ status: 404 });
	});
});
