import { describe, expect, it } from "vitest";

import { canSee, canSeePhoto, pageTier } from "../src/site/tier.js";
import {
	BODY_MAX,
	deleteSectionRow,
	getSection,
	listSections,
	listUpdates,
	moveSection,
	saveSection,
	TITLE_MAX,
	validateSection,
} from "../src/site/sections.js";
import type { Section } from "../src/storage.js";
import { createFakeCollection } from "./fake-storage.js";

const coll = () => createFakeCollection<Section>();
const input = (over: Record<string, unknown> = {}) => ({ title: "Schedule", body: "Day one", visibility: "invited", ...over });
const valid = (over: Record<string, unknown> = {}) => {
	const r = validateSection(input(over));
	if (!r.ok) throw new Error(r.error);
	return r.value;
};

describe("canSee / pageTier", () => {
	it("hidden is organizer-only, invited needs an invite, public is everyone", () => {
		expect([canSee("public", "public"), canSee("public", "invited"), canSee("public", "hidden")]).toEqual([true, false, false]);
		expect([canSee("invited", "public"), canSee("invited", "invited"), canSee("invited", "hidden")]).toEqual([true, true, false]);
		expect([canSee("organizer", "public"), canSee("organizer", "invited"), canSee("organizer", "hidden")]).toEqual([true, true, true]);
	});
	it("an uncaptioned photo is organizer-only, on top of its section's visibility", () => {
		expect(canSeePhoto("invited", "invited", { alt: "A view" })).toBe(true);
		expect(canSeePhoto("invited", "invited", { alt: "" })).toBe(false);
		expect(canSeePhoto("organizer", "invited", { alt: "" })).toBe(true);
		expect(canSeePhoto("invited", "invited", { alt: "A view", pending: true })).toBe(false);
		expect(canSeePhoto("organizer", "invited", { alt: "A view", pending: true })).toBe(true);
		expect(canSeePhoto("invited", "hidden", { alt: "A view" })).toBe(false);
		expect(canSeePhoto("public", "invited", { alt: "A view" })).toBe(false);
	});
	it("the page view never shows hidden content, even to organizers", () => {
		expect(pageTier("organizer")).toBe("invited");
		expect(pageTier("invited")).toBe("invited");
		expect(pageTier("public")).toBe("public");
	});
});

describe("validateSection", () => {
	it("trims, normalises line endings and defaults to a section", () => {
		expect(validateSection(input({ title: "  Schedule ", body: "a\r\nb  \n" }))).toEqual({
			ok: true,
			value: { title: "Schedule", body: "a\nb", visibility: "invited", kind: "section", publishedAt: null },
		});
	});
	it("an update needs a real calendar date", () => {
		expect(validateSection(input({ kind: "update", publishedAt: "2026-12-04" }))).toMatchObject({
			ok: true,
			value: { kind: "update", publishedAt: "2026-12-04" },
		});
		expect(validateSection(input({ kind: "update" }))).toEqual({ ok: false, error: "Pick a publish date for the update." });
		expect(validateSection(input({ kind: "update", publishedAt: "2026-02-30" }))).toMatchObject({ ok: false });
	});
	it("refuses public sections: those are EmDash content", () => {
		expect(validateSection(input({ visibility: "public" }))).toEqual({
			ok: false,
			error: "Public sections belong in EmDash content, not here. Pick invited or hidden.",
		});
	});
	it("checks the title, body and kind", () => {
		expect(validateSection(input({ title: " " }))).toMatchObject({ ok: false });
		expect(validateSection(input({ title: "x".repeat(TITLE_MAX + 1) }))).toMatchObject({ ok: false });
		expect(validateSection(input({ body: "x".repeat(BODY_MAX + 1) }))).toMatchObject({ ok: false });
		expect(validateSection(input({ kind: "post" }))).toMatchObject({ ok: false });
	});
});

describe("saveSection", () => {
	it("creates sections at the end of the page, and updates with the revision read", async () => {
		const c = coll();
		const a = await saveSection(c, null, valid({ title: "A" }), "ed", "t1", null);
		const b = await saveSection(c, null, valid({ title: "B" }), "ed", "t2", null);
		expect((await listSections(c)).map((s) => [s.section.title, s.section.position])).toEqual([["A", 1], ["B", 2]]);

		const updated = await saveSection(c, a.id, valid({ title: "A2" }), "ed2", "t3", a.revision);
		expect(updated.id).toBe(a.id);
		expect((await getSection(c, a.id))!.section).toMatchObject({ title: "A2", position: 1, createdAt: "t1", updatedAt: "t3", updatedBy: "ed2" });
		expect(b.id).not.toBe(a.id);
	});

	it("409s a stale revision, 400s a missing one, 404s an unknown id", async () => {
		const c = coll();
		const a = await saveSection(c, null, valid(), "ed", "t1", null);
		await saveSection(c, a.id, valid({ title: "B" }), "ed", "t2", a.revision);
		await expect(saveSection(c, a.id, valid({ title: "C" }), "ed", "t3", a.revision)).rejects.toMatchObject({ status: 409 });
		await expect(saveSection(c, a.id, valid(), "ed", "t3", null)).rejects.toMatchObject({ status: 400 });
		await expect(saveSection(c, "nope", valid(), "ed", "t3", "1")).rejects.toMatchObject({ status: 404 });
	});

	it("an update turned back into a section moves to the end of the page", async () => {
		const c = coll();
		const u = await saveSection(c, null, valid({ kind: "update", publishedAt: "2026-12-01" }), "ed", "t1", null);
		await saveSection(c, null, valid({ title: "S1" }), "ed", "t2", null);
		await saveSection(c, null, valid({ title: "S2" }), "ed", "t3", null);
		await saveSection(c, u.id, valid({ title: "Was update" }), "ed", "t4", u.revision);
		expect((await listSections(c)).map((s) => s.section.title)).toEqual(["S1", "S2", "Was update"]);
	});
});

describe("listUpdates / moveSection / deleteSectionRow", () => {
	it("lists updates newest first, apart from page sections", async () => {
		const c = coll();
		await saveSection(c, null, valid({ title: "old", kind: "update", publishedAt: "2026-11-01" }), "ed", "t1", null);
		await saveSection(c, null, valid({ title: "new", kind: "update", publishedAt: "2026-12-01" }), "ed", "t2", null);
		await saveSection(c, null, valid({ title: "page" }), "ed", "t3", null);
		expect((await listUpdates(c)).map((s) => s.section.title)).toEqual(["new", "old"]);
		expect((await listSections(c)).map((s) => s.section.title)).toEqual(["page"]);
	});

	it("moves a section past its neighbour and renumbers 1..n", async () => {
		const c = coll();
		const ids = [];
		for (const t of ["A", "B", "C"]) ids.push((await saveSection(c, null, valid({ title: t }), "ed", "t", null)).id);
		await deleteSectionRow(c, ids[1]!);
		expect(await moveSection(c, ids[2]!, "up", "t2")).toBe(true);
		expect((await listSections(c)).map((s) => s.section.title)).toEqual(["C", "A"]);
		expect(await moveSection(c, ids[2]!, "up", "t3")).toBe(false);
		expect(await moveSection(c, "nope", "down", "t3")).toBe(false);
	});
});
