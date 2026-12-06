import { describe, expect, it } from "vitest";

import {
	ALT_MAX,
	addPhoto,
	capAlt,
	deletePhoto,
	deleteSection,
	movePhoto,
	PHOTO_MAX_BYTES,
	photoForViewer,
	photosFor,
	preparePhoto,
	setPhotoAlt,
} from "../src/site/photos.js";
import { saveSection } from "../src/site/sections.js";
import type { Photo, Section } from "../src/storage.js";
import { fakeBucket } from "./fake-bucket.js";
import { createFakeCollection } from "./fake-storage.js";
import { pngWithText } from "./images.js";

function setup() {
	return { sections: createFakeCollection<Section>(), photos: createFakeCollection<Photo>(), bucket: fakeBucket() };
}
async function section(s: ReturnType<typeof setup>, visibility: "invited" | "hidden" = "invited") {
	return (await saveSection(s.sections, null, { title: "S", body: "", visibility, kind: "section", publishedAt: null }, "ed", "t", null)).id;
}
function prepared() {
	const p = preparePhoto(pngWithText(640, 480));
	if (!p.ok) throw new Error(p.error);
	return p;
}

describe("preparePhoto", () => {
	it("sniffs the type, strips metadata and reads the size from the bytes", () => {
		const p = prepared();
		expect(p).toMatchObject({ contentType: "image/png", width: 640, height: 480 });
		expect(new TextDecoder().decode(p.bytes)).not.toContain("camera notes");
	});
	it("refuses empty, oversized, unknown and unreadable input", () => {
		expect(preparePhoto(new Uint8Array())).toEqual({ ok: false, error: "That file is empty." });
		expect(preparePhoto(new Uint8Array(PHOTO_MAX_BYTES + 1))).toEqual({ ok: false, error: "Photos max out at 8 MB." });
		expect(preparePhoto(new TextEncoder().encode("GIF89a…"))).toEqual({ ok: false, error: "Photos must be JPEG, PNG or WebP." });
		expect(preparePhoto(pngWithText(640, 480).slice(0, 40))).toEqual({ ok: false, error: "Couldn't read that photo." });
	});
});

describe("addPhoto / photosFor", () => {
	it("stores the stripped bytes under the photo id, then the row, in order", async () => {
		const s = setup();
		const sid = await section(s);
		const a = await addPhoto(s, s.bucket, sid, prepared(), "t1");
		const b = await addPhoto(s, s.bucket, sid, prepared(), "t2");
		expect(s.bucket.objects.get(a)).toMatchObject({ contentType: "image/png" });
		const list = (await photosFor(s.photos, [sid])).get(sid)!;
		expect(list.map((p) => [p.id, p.photo.position, p.photo.alt])).toEqual([[a, 1, ""], [b, 2, ""]]);
	});
	it("refuses photos on updates (they render without photos)", async () => {
		const s = setup();
		const u = await saveSection(s.sections, null, { title: "U", body: "", visibility: "invited", kind: "update", publishedAt: "2026-12-01" }, "ed", "t", null);
		await expect(addPhoto(s, s.bucket, u.id, prepared(), "t")).rejects.toMatchObject({ status: 400 });
		expect(s.bucket.objects.size).toBe(0);
	});
	it("looks photos up for many sections in batches (D1 caps bound parameters)", async () => {
		const s = setup();
		const ids: string[] = [];
		for (let i = 0; i < 120; i++) ids.push(await section(s));
		const last = ids[119]!;
		const photo = await addPhoto(s, s.bucket, last, prepared(), "t");
		const queries: unknown[] = [];
		const query = s.photos.query.bind(s.photos);
		s.photos.query = async (o) => {
			queries.push(o?.where);
			return query(o);
		};
		const map = await photosFor(s.photos, ids);
		expect(map.get(last)!.map((p) => p.id)).toEqual([photo]);
		for (const w of queries) expect((w as { sectionId: { in: string[] } }).sectionId.in.length).toBeLessThanOrEqual(50);
		expect(queries.length).toBeGreaterThanOrEqual(3);
	});
	it("rolls back if the section is deleted while the bytes upload", async () => {
		const s = setup();
		const sid = await section(s);
		const racing = {
			...s.bucket,
			put: async (key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) => {
				const r = await s.bucket.put(key, value, opts);
				await deleteSection(s, s.bucket, sid); // finds no photo rows yet
				return r;
			},
		};
		await expect(addPhoto(s, racing, sid, prepared(), "t")).rejects.toMatchObject({ status: 404 });
		expect(s.bucket.objects.size).toBe(0);
		expect(await s.photos.count()).toBe(0);
	});
	it("404s an unknown section and leaves no object behind", async () => {
		const s = setup();
		await expect(addPhoto(s, s.bucket, "nope", prepared(), "t")).rejects.toMatchObject({ status: 404 });
		expect(s.bucket.objects.size).toBe(0);
	});
});

describe("alt, move, delete", () => {
	it("caps alt text by code points, never splitting an emoji", () => {
		const text = `${"a".repeat(ALT_MAX - 1)}😀`;
		expect(capAlt(` ${text} `)).toBe(text);
		const cut = capAlt(`${"a".repeat(ALT_MAX - 1)}😀😀`);
		expect([...cut]).toHaveLength(ALT_MAX);
		expect(cut.endsWith("😀")).toBe(true);
	});
	it("trims and caps alt text", async () => {
		const s = setup();
		const id = await addPhoto(s, s.bucket, await section(s), prepared(), "t");
		expect(await setPhotoAlt(s.photos, id, `  ${"a".repeat(ALT_MAX + 10)} `)).toBe(true);
		expect((await s.photos.get(id))!.alt).toHaveLength(ALT_MAX);
		expect(await setPhotoAlt(s.photos, "nope", "x")).toBe(false);
	});
	it("moves within a section and renumbers", async () => {
		const s = setup();
		const sid = await section(s);
		const [a, b, c] = [await addPhoto(s, s.bucket, sid, prepared(), "t"), await addPhoto(s, s.bucket, sid, prepared(), "t"), await addPhoto(s, s.bucket, sid, prepared(), "t")];
		await deletePhoto(s.photos, s.bucket, b);
		expect(await movePhoto(s.photos, c, "up")).toBe(true);
		expect((await photosFor(s.photos, [sid])).get(sid)!.map((p) => [p.id, p.photo.position])).toEqual([[c, 1], [a, 2]]);
		expect(await movePhoto(s.photos, c, "up")).toBe(false);
		expect(s.bucket.objects.has(b)).toBe(false);
	});
	it("deletes a section's photos (rows and objects) before the section", async () => {
		const s = setup();
		const sid = await section(s);
		const id = await addPhoto(s, s.bucket, sid, prepared(), "t");
		expect(await deleteSection(s, s.bucket, sid)).toBe(true);
		expect([await s.sections.get(sid), await s.photos.get(id), s.bucket.objects.has(id)]).toEqual([null, null, false]);
		expect(await deleteSection(s, s.bucket, sid)).toBe(false);
	});
	it("deletes objects before rows, so an R2 failure leaves nothing unreachable", async () => {
		const s = setup();
		const sid = await section(s);
		const id = await addPhoto(s, s.bucket, sid, prepared(), "t");
		const failing = { ...s.bucket, delete: async () => { throw new Error("R2 down"); } };
		await expect(deleteSection(s, failing, sid)).rejects.toThrow("R2 down");
		await expect(deletePhoto(s.photos, failing, id)).rejects.toThrow("R2 down");
		// The rows are still there to find the objects by on retry.
		expect(await s.photos.get(id)).not.toBeNull();
		expect(await deleteSection(s, s.bucket, sid)).toBe(true);
		expect(s.bucket.objects.has(id)).toBe(false);
	});
	it("cleans up an upload that lands between the section delete's photo read and its delete", async () => {
		const s = setup();
		const sid = await section(s);
		let lateId = "";
		const del = s.sections.delete.bind(s.sections);
		s.sections.delete = async (id) => {
			// The upload completes here: its section check still passes.
			lateId = await addPhoto(s, s.bucket, sid, prepared(), "t");
			return del(id);
		};
		expect(await deleteSection(s, s.bucket, sid)).toBe(true);
		expect(lateId).not.toBe("");
		expect([await s.photos.get(lateId), s.bucket.objects.has(lateId)]).toEqual([null, false]);
	});
	it("without a bucket, only a section with no photos can be deleted", async () => {
		const s = setup();
		const withPhoto = await section(s);
		await addPhoto(s, s.bucket, withPhoto, prepared(), "t");
		expect(await deleteSection(s, null, withPhoto)).toBe("has-photos");
		expect(await deleteSection(s, null, await section(s))).toBe(true);
	});
});

describe("photoForViewer", () => {
	it("follows the section's visibility, and keeps uncaptioned photos for organizers", async () => {
		const s = setup();
		const invited = await addPhoto(s, s.bucket, await section(s, "invited"), prepared(), "t");
		const hidden = await addPhoto(s, s.bucket, await section(s, "hidden"), prepared(), "t");
		const see = async (id: string, tier: "public" | "invited" | "organizer") => (await photoForViewer(s, id, tier)) !== null;

		expect([await see(invited, "public"), await see(invited, "invited"), await see(invited, "organizer")]).toEqual([false, false, true]);
		await setPhotoAlt(s.photos, invited, "A view");
		expect([await see(invited, "public"), await see(invited, "invited")]).toEqual([false, true]);

		await setPhotoAlt(s.photos, hidden, "Draft");
		expect([await see(hidden, "invited"), await see(hidden, "organizer")]).toEqual([false, true]);
		expect(await see("nope", "organizer")).toBe(false);
	});
});
