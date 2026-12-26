import { beforeEach, describe, expect, it } from "vitest";

import type { Registration, Section } from "../../src/storage.js";
import { pngWithText } from "../../tests/images.js";
import { CAPS } from "../src/caps.js";
import { as, on, reset, Screen, send, world } from "./screen.js";

/** The invite-only content and who's coming pages. */

const EDITOR = as(40);
const editor = () => new Screen("/content", (input) => send(input, EDITOR)).load();
const section = (over: Partial<Section> = {}): Section => ({ title: "Schedule", body: "Day one", visibility: "invited", kind: "section", publishedAt: null, position: 1, createdAt: "t", updatedAt: "t", updatedBy: "u", ...over });
const titles = (s: Screen) => s.rows.map((r) => r.title);
const photos = async () => (await world.storage.photos.query({ orderBy: { position: "asc" }, limit: 100 })).items;
const photo = (position: number, over: object = {}) => ({ sectionId: "s1", alt: `Photo ${position}`, width: 4, height: 3, contentType: "image/png" as const, position, createdAt: "2026-01-01T00:00:00.000Z", ...over });
const menu = (s: Screen, row: number) => s.rows[row].move?.items.map((i: any) => i.label) ?? [];

beforeEach(() => void reset());

describe("sections and updates", () => {
	it("lets an Editor write a section, then an update, and edit them", async () => {
		const s = await editor();
		await s.press("Add section");
		await s.submit("save", { title: "Arrivals", body: "Shuttle at 3", visibility: "invited" });
		expect(s.toast?.message).toBe("Saved “Arrivals”.");
		expect(s.rows).toMatchObject([{ title: "Arrivals", who: "Invited guests", photos: 0 }]);
		await s.press("Updates");
		await s.press("Add update");
		await s.submit("save", { title: "News", publishedAt: "2026-02-01" });
		expect(s.rows).toMatchObject([{ title: "News", who: "Hidden draft", date: "2026-02-01" }]);
		await s.press("Edit");
		await s.submit("save", { kind: "section" });
		expect(titles(s)).toEqual(["Arrivals", "News"]);
		const saved = (await world.storage.sections.query({ where: { kind: "section" }, orderBy: { position: "asc" } })).items.map((i) => i.data);
		expect(saved).toMatchObject([{ body: "Shuttle at 3", position: 1, updatedBy: "01ADMIN" }, { title: "News", position: 2, publishedAt: null }]);
	});

	it("keeps what was typed after a refusal, and never overwrites someone else's save", async () => {
		await world.storage.sections.put("s1", section());
		const mine = await editor();
		await mine.press("Edit");
		const id = mine.form("save").block_id;
		await mine.submit("save", { title: " " });
		expect(mine.problem).toMatch(/Give the section a title/);
		expect(mine.form("save").block_id).toBe(id);
		await world.storage.sections.put("s1", section({ title: "Theirs" }));
		await mine.submit("save", { title: "Mine" });
		expect(mine.problem).toMatch(/changed since you opened it/);
		expect((await world.storage.sections.get("s1"))!.title).toBe("Theirs");
		await mine.press("Discard my changes and reload");
		await mine.submit("save", { title: "Mine" });
		expect((await world.storage.sections.get("s1"))!.title).toBe("Mine");
	});

	it("keeps the text on screen when the section was deleted meanwhile", async () => {
		await world.storage.sections.put("s1", section());
		const s = await editor();
		await s.press("Edit");
		const id = s.form("save").block_id;
		await world.storage.sections.delete("s1");
		await s.submit("save", { title: "Mine" });
		expect(s.problem).toMatch(/not found/i);
		expect(s.form("save").block_id).toBe(id);
	});

	it("refuses more than a site may hold, including by turning one kind into the other", async () => {
		for (const kind of ["section", "update"] as const) {
			for (let i = 0; i < CAPS.sections; i++) await world.storage.sections.put(`${kind}${i}`, section({ kind, position: i, publishedAt: kind === "update" ? "2026-01-01" : null }));
		}
		const s = await editor();
		await s.press("Add section");
		await s.submit("save", { title: "One more" });
		expect(s.problem).toMatch(/can hold 200 sections, and yours is full/);
		await s.submit("save", { title: "One more", kind: "update" });
		expect(s.problem).toMatch(/can hold 200 updates/);
		await s.press("Back");
		await s.press("Edit");
		await s.submit("save", { kind: "update", publishedAt: "2026-01-01" });
		expect(s.problem).toMatch(/can hold 200 updates/);
		await s.press("Back");
		await s.press("Edit");
		await s.submit("save", { title: "Renamed" });
		expect(s.toast?.message).toBe("Saved “Renamed”.");
		expect(await world.storage.sections.count()).toBe(400);
	});

	it("moves sections, across pages of the list too", async () => {
		for (let i = 1; i <= 27; i++) await world.storage.sections.put(`s${i}`, section({ title: `S${i}`, position: i }));
		const s = await editor();
		expect(menu(s, 0)).toEqual(["Down"]);
		expect(menu(s, 24)).toEqual(["Up", "Down"]);
		await s.choose("Move", "Down", 24);
		expect(titles(s).at(-1)).toBe("S26");
		await s.press("Next page");
		expect(titles(s)).toEqual(["S25", "S27"]);
		expect(menu(s, 1)).toEqual(["Up"]);
		await s.choose("Move", "Up", 0);
		expect(titles(s)).toEqual(["S26", "S27"]);
	});

	it("deletes a section with every photo it may hold, bytes included, within the call limit", async () => {
		await world.storage.sections.put("s1", section());
		for (let i = 0; i < CAPS.photos; i++) {
			await world.storage.photos.put(`p${i}`, photo(i));
			await world.storage.photoChunks.put(`p${i}:0`, { photoId: `p${i}`, of: 1, data: "AAAA" });
		}
		const s = await editor();
		expect(s.rows[0].photos).toBe(500);
		expect(s.rows[0].remove.confirm.text).toContain("“Schedule” and its 500 photos");
		await s.press("Delete");
		expect(s.toast?.message).toBe("Deleted.");
		expect([await world.storage.sections.count(), await world.storage.photos.count(), await world.storage.photoChunks.count()]).toEqual([0, 0, 0]);
	});

	it("shows full lists of the longest rows within EmDash's limits", async () => {
		for (let i = 0; i < 60; i++) await world.storage.sections.put(`section-with-a-long-id-${i}`, section({ title: "名".repeat(120), body: "名".repeat(20_000), position: i }));
		for (let i = 0; i < 60; i++) await world.storage.photos.put(`p${i}`, photo(i, { sectionId: "section-with-a-long-id-0", alt: "名".repeat(300) }));
		const s = await editor();
		expect(s.rows).toHaveLength(25);
		await s.press("Photos");
		expect(s.rows).toHaveLength(25);
		await s.press("Back");
		await s.press("Edit");
		expect(s.field("save", "body").initial_value).toHaveLength(20_000);
	});
});

describe("photos", () => {
	beforeEach(async () => {
		await world.storage.sections.put("s1", section());
		world.library.add("m1", pngWithText(640, 480), { filename: "room.png", alt: "The room" });
	});
	const choose = async () => {
		const s = await editor();
		await s.press("Photos");
		await s.press("Import a photo");
		return s.press("Choose");
	};

	it("imports one, having said what happens to the original", async () => {
		world.library.add("m2", new Uint8Array(5), { filename: "x.svg", mimeType: "image/svg+xml" });
		world.library.add("m3", new Uint8Array(5), { filename: "x.pdf", mimeType: "application/pdf" });
		const s = await editor();
		await s.press("Photos");
		await s.press("Import a photo");
		expect(s.text).toContain("Photos in the Media Library are public.");
		expect(s.text).toContain("/_emdash/api/media/asset/m1/room.png");
		expect(s.text).toContain("x.svg");
		expect(s.text).not.toContain("x.pdf");
		expect(s.buttons().filter((b) => b === "Choose")).toHaveLength(1);
		await s.press("Choose");
		expect(s.text).toContain("“room.png” will be deleted from the Media Library.");
		expect(s.text).toContain("can't tell whether a page on your site uses this image");
		expect(s.text).toContain("use Copy URL");
		expect(s.field("import", "alt").initial_value).toBe("The room");
		await s.submit("import");
		expect(s.toast?.message).toBe("Imported “room.png” and deleted it from the Media Library.");
		expect(s.rows).toMatchObject([{ alt: "The room", size: "640 × 480", status: "On the site" }]);
		expect(world.library.files.has("m1")).toBe(false);
	});

	it("doesn't show an image from anywhere but EmDash, which would refuse the whole page", async () => {
		world.library.add("m1", pngWithText(4, 3), { url: "https://cdn.example/m1.png" });
		const s = await choose();
		expect(s.text).toContain("EmDash can't show this image here.");
	});

	it("warns on every view until an unfinished import is done, and won't delete around it", async () => {
		const remove = world.library.media.delete;
		world.library.media.delete = async () => {
			throw new Error("down");
		};
		const s = await choose();
		await s.submit("import");
		expect(s.problem).toMatch(/“room.png” hasn't finished importing/);
		const fresh = await editor();
		for (const go of [null, "Photos", "Import a photo"]) {
			if (go) await fresh.press(go);
			expect(fresh.text).toContain("“room.png” hasn't finished importing.");
			// Too late to stop: the original is on its way out.
			expect(fresh.has("Stop importing")).toBe(false);
		}
		await fresh.press("Back");
		expect(fresh.rows).toMatchObject([{ status: "Import not finished" }]);
		expect(fresh.rows[0].remove).toBeUndefined();
		await fresh.act("removePhoto", JSON.stringify({ s: { view: "photos", kind: "section", id: "s1" }, a: (await photos())[0]!.id }));
		expect(fresh.problem).toMatch(/hasn't finished importing into this section/);
		await fresh.press("Back");
		await fresh.press("Delete");
		expect(fresh.problem).toMatch(/hasn't finished importing into this section/);
		await fresh.press("Try again");
		expect(fresh.problem).toMatch(/still couldn't finish/);
		world.library.media.delete = remove;
		await fresh.press("Try again");
		expect(fresh.toast?.message).toBe("Import finished.");
		expect(fresh.text).not.toContain("hasn't finished");
		await fresh.press("Delete");
		expect(await photos()).toEqual([]);
	});

	it("can stop an import that hasn't copied the photo", async () => {
		const read = world.library.media.readBytes;
		world.library.media.readBytes = async () => {
			throw new Error("down");
		};
		const s = await choose();
		await s.submit("import");
		world.library.media.readBytes = read;
		await s.press("Stop importing");
		expect(s.toast?.message).toMatch(/Import stopped. The original is still in the Media Library/);
		expect(s.text).not.toContain("hasn't finished");
		expect(world.library.files.has("m1")).toBe(true);
	});

	it("edits alt text, moves and deletes photos", async () => {
		for (let i = 1; i <= 3; i++) await world.storage.photos.put(`p${i}`, photo(i, i === 3 ? { alt: "" } : {}));
		await world.storage.photoChunks.put("p1:0", { photoId: "p1", of: 1, data: "AAAA" });
		const s = await editor();
		await s.press("Photos");
		expect(s.rows.map((r) => r.status)).toEqual(["On the site", "On the site", "Hidden until it has alt text"]);
		await s.press("Alt text", 2);
		await s.submit("saveAlt", { alt: " The lake " });
		expect(s.rows[2]).toMatchObject({ alt: "The lake", status: "On the site" });
		await s.choose("Move", "Up", 2);
		expect(s.rows.map((r) => r.alt)).toEqual(["Photo 1", "The lake", "Photo 2"]);
		await s.press("Delete");
		expect(s.rows.map((r) => r.alt)).toEqual(["The lake", "Photo 2"]);
		expect(await world.storage.photoChunks.count()).toBe(0);
	});

	it("goes to the photos after a retry from the import view, whose image is gone", async () => {
		const remove = world.library.media.delete;
		world.library.media.delete = async () => {
			throw new Error("down");
		};
		const s = await choose();
		await s.submit("import");
		world.library.media.delete = remove;
		await s.press("Try again");
		expect(s.problem).toBeUndefined();
		expect(s.toast?.message).toBe("Import finished.");
		expect(s.rows).toMatchObject([{ alt: "The room", status: "On the site" }]);
	});

	it("won't turn a section into an update while a photo is importing into it", async () => {
		const read = world.library.media.readBytes;
		world.library.media.readBytes = async () => {
			throw new Error("down");
		};
		await (await choose()).submit("import");
		world.library.media.readBytes = read;
		const s = await editor();
		await s.press("Edit");
		await s.submit("save", { kind: "update", publishedAt: "2026-01-01" });
		expect(s.problem).toMatch(/hasn't finished importing into this section. Try it again or stop it first, then make this an update/);
		await s.submit("save", { title: "Renamed" });
		expect(titles(s)).toEqual(["Renamed"]);
	});

	it("lets a stopped import's leftover photo be deleted", async () => {
		await world.storage.photos.put("p1", photo(1, { pending: true }));
		const s = await editor();
		await s.press("Photos");
		expect(s.rows).toMatchObject([{ status: "Import was stopped" }]);
		await s.press("Delete");
		expect(await photos()).toEqual([]);
	});

	it("moves a photo up from the top of the next page", async () => {
		for (let i = 1; i <= 27; i++) await world.storage.photos.put(`p${i}`, photo(i));
		const s = await editor();
		await s.press("Photos");
		await s.press("Next page");
		expect(s.rows.map((r) => r.alt)).toEqual(["Photo 26", "Photo 27"]);
		await s.choose("Move", "Up");
		expect((await photos()).slice(23).map((p) => p.data.alt)).toEqual(["Photo 24", "Photo 26", "Photo 25", "Photo 27"]);
	});

	it("says why, when trying again turns out to be no use", async () => {
		const read = world.library.media.readBytes;
		world.library.media.readBytes = async () => {
			throw new Error("down");
		};
		const s = await choose();
		await s.submit("import");
		world.library.media.readBytes = read;
		world.library.add("m1", new TextEncoder().encode("GIF89a"), { filename: "room.png" });
		await s.press("Try again");
		expect(s.problem).toMatch(/Photos must be JPEG, PNG or WebP/);
	});

	it("pages through a big library", async () => {
		for (let i = 2; i <= 30; i++) world.library.add(`m${i}`, pngWithText(4, 3), { filename: `${"名".repeat(200)}${i}.png`, alt: "名".repeat(5000) });
		const s = await editor();
		await s.press("Photos");
		await s.press("Import a photo");
		expect(s.buttons().filter((b) => b === "Choose")).toHaveLength(12);
		await s.press("Next page");
		await s.press("Next page");
		expect(s.buttons().filter((b) => b === "Choose")).toHaveLength(6);
		await s.press("Choose");
		expect(s.field("import", "alt").initial_value).toHaveLength(300);
	});

	it("goes back to the list when the section, photo or image is gone", async () => {
		const at = (over: object) => JSON.stringify({ s: { view: "photos", kind: "section", id: "s1", ...over }, a: "" });
		const s = await editor();
		for (const [over, message] of [[{ id: "nope" }, /section no longer exists/], [{ view: "alt", photo: "nope" }, /photo no longer exists/], [{ view: "import", media: "nope" }, /no longer in the Media Library/], [{ view: "edit", id: "nope" }, /section no longer exists/]] as const) {
			await s.act("go", at(over));
			expect(s.problem).toMatch(message);
			expect(titles(s)).toEqual(["Schedule"]);
		}
	});
});

describe("who's coming", () => {
	const did = (i: number) => `did:web:guest${i}.example`;
	const guest = (i: number, over: Partial<Registration> = {}): Registration => ({
		did: did(i), handle: `guest${i}.example`, formId: "f1", formVersion: 1, status: "confirmed", answers: { name: `Guest ${i}` }, agreements: {}, agreedAt: null,
		createdAt: "t", updatedAt: `2026-01-01T00:${String(i % 60).padStart(2, "0")}:00.000Z`, ...over,
	});

	it("adds people, writes blurbs, moves and removes them", async () => {
		for (let i = 1; i <= 3; i++) await world.storage.registrations.put(did(i), guest(i));
		await world.storage.registrations.put(did(4), guest(4, { status: "declined" }));
		const s = await on("/whos-coming");
		await s.press("Add people");
		expect(s.rows.map((r) => r.name)).toEqual(["Guest 3", "Guest 2", "Guest 1"]);
		await s.press("Show on the site");
		await s.press("Show on the site");
		expect(s.buttons().filter((b) => b === "Remove from the site")).toHaveLength(2);
		await s.press("Back");
		expect(s.rows.map((r) => r.name)).toEqual(["Guest 3", "Guest 2"]);
		await s.press("Blurb");
		await s.submit("saveBlurb", { blurb: "x".repeat(141) });
		expect(s.problem).toMatch(/140 characters/);
		await s.submit("saveBlurb", { blurb: "Builds feeds" });
		await s.choose("Move", "Down");
		expect(s.rows).toMatchObject([{ name: "Guest 2" }, { name: "Guest 3", blurb: "Builds feeds" }]);
		await world.storage.registrations.put(did(2), guest(2, { status: "declined" }));
		await s.press("Remove", 1);
		expect(s.rows).toMatchObject([{ name: "Guest 2", status: "Hidden: no longer coming" }]);
		expect(s.rows[0].move).toBeUndefined();
		await s.press("Remove");
		expect(s.rows).toEqual([]);
		expect((await world.storage.featured.get(did(3)))!).toMatchObject({ shown: false, blurb: "Builds feeds" });
	});

	it("refuses the 201st card and people who aren't confirmed", async () => {
		for (let i = 0; i <= CAPS.cards; i++) {
			await world.storage.registrations.put(did(i), guest(i, { answers: { name: "名".repeat(500) } }));
			if (i < CAPS.cards) await world.storage.featured.put(did(i), { blurb: "名".repeat(140), shown: true, position: i, updatedAt: "t" });
		}
		const s = await on("/whos-coming");
		await s.choose("Move", "Down", 5);
		expect(s.problem).toBeUndefined();
		await s.act("show", JSON.stringify({ s: { view: "add" }, a: did(CAPS.cards) }));
		expect(s.problem).toMatch(/can show 200 people, and yours is full/);
		await s.act("show", JSON.stringify({ s: { view: "add" }, a: did(1) }));
		expect(s.toast?.message).toBe("Added to the site.");
		await s.act("hide", JSON.stringify({ s: { view: "shown" }, a: did(1) }));
		await s.act("show", JSON.stringify({ s: { view: "add" }, a: "did:web:stranger.example" }));
		expect(s.problem).toMatch(/Only confirmed registrants/);
	});
});
