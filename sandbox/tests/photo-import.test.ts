import { beforeEach, describe, expect, it } from "vitest";

import { deleteSection, preparePhoto } from "../../src/site/photos.js";
import type { Section } from "../../src/storage.js";
import { exif, jpegWith, pngOfSize, pngWithChunk, pngWithText } from "../../tests/images.js";
import { orientationOf } from "../src/orientation.js";
import { type ImportContext, resumeImport, retryImport, startImport, stopImport, unfinishedImports } from "../src/photo-import.js";
import { photoStore } from "../src/photo-store.js";
import { counting, reset, world } from "./screen.js";

/**
 * An import moves a private photo out of a public library. It can be cut off at
 * any call, so these tests cut it off at every one.
 */

const NOW = new Date("2026-03-01T10:00:00.000Z");
const input = { mediaId: "m1", sectionId: "s1", alt: "The room" };
const section: Section = { title: "Schedule", body: "", visibility: "invited", kind: "section", publishedAt: null, position: 1, createdAt: "t", updatedAt: "t", updatedBy: "u" };
const original = pngWithText(640, 480);
const prepared = preparePhoto(original);
const stripped = prepared.ok ? prepared.bytes : new Uint8Array();

async function reload() {
	reset();
	await world.storage.sections.put("s1", section);
	world.library.add("m1", original, { filename: "room.png" });
}
beforeEach(reload);

/** A context with the shared storage names. `around` sees every call before it's made. */
function ctx(around?: (n: number) => unknown): ImportContext {
	const made: string[] = [];
	const base = world.ctx() as Record<string, any>;
	const counted = counting(base, made, async (call) => {
		await around?.(made.length);
		return call();
	}) as any;
	counted.storage = { sections: counted.storage.sections, photos: counted.storage.photos, photoChunks: counted.storage.photo_chunks };
	// Logging isn't awaited, so being cut off can't show up there.
	return Object.assign(counted, { made, log: base.log });
}
const callsIn = async (run: (c: ImportContext) => Promise<unknown>) => {
	const c = ctx();
	await run(c);
	return (c as unknown as { made: string[] }).made;
};

/** Which call of an import is the `nth` with this name. */
async function callNumber(name: string, nth = 1) {
	const made = await callsIn((c) => startImport(c, input, NOW));
	await reload();
	let seen = 0;
	return made.findIndex((m) => m === name && ++seen === nth) + 1;
}

async function outcome() {
	const photos = (await world.storage.photos.query({})).items;
	const copies = await Promise.all(photos.map(async (p) => {
		const stored = await photoStore(world.storage.photoChunks).get(p.id);
		return stored !== null && Buffer.compare(new Uint8Array(await stored.arrayBuffer()), stripped) === 0;
	}));
	return {
		original: world.library.files.has("m1"),
		photos: photos.length,
		/** Guests can see one. */
		visible: photos.filter((p) => !p.data.pending).length,
		intact: copies.filter(Boolean).length,
		chunks: await world.storage.photoChunks.count(),
		records: (await unfinishedImports(ctx())).length,
	};
}
const FINISHED = { original: false, photos: 1, visible: 1, intact: 1, chunks: 1, records: 0 };
const UNTOUCHED = { original: true, photos: 0, visible: 0, intact: 0, chunks: 0, records: 0 };

/** True at every moment, whatever was cut off. */
async function check(when: string) {
	const o = await outcome();
	expect(o.original || o.intact === 1, `${when}: the photo is lost ${JSON.stringify(o)}`).toBe(true);
	expect(o.visible && o.original, `${when}: guests see it while the original is public`).toBeFalsy();
	expect(o.photos === 0 || o.visible === o.photos || o.records === 1, `${when}: unfinished, and nobody is told ${JSON.stringify(o)}`).toBe(true);
	return o;
}

/** Run every scheduled try, latest name first gone, until none is left. */
async function runSchedule(max = 6) {
	for (let i = 0; i < max && world.tasks.size; i++) {
		const [name, { data }] = [...world.tasks.entries()].at(-1)!;
		world.tasks.clear();
		void name;
		await retryImport(ctx(), data, () => NOW);
	}
}
const dies = (at: number) => (n: number) => {
	if (n >= at) throw new Error("cut off");
};

describe("import", () => {
	it("copies the photo without its metadata, deletes the original, and leaves nothing pending", async () => {
		await startImport(ctx(), input, NOW);
		expect(await outcome()).toEqual(FINISHED);
		const [photo] = (await world.storage.photos.query({})).items;
		expect(photo!.data).toMatchObject({ sectionId: "s1", alt: "The room", width: 640, height: 480, contentType: "image/png", position: 1, pending: false });
		expect(Buffer.from(original).includes("camera notes")).toBe(true);
		expect(Buffer.from(stripped).includes("camera notes")).toBe(false);
	});

	it("takes the biggest photo within the call limit, whole", async () => {
		const big = pngOfSize(8 * 1024 * 1024);
		world.library.add("m1", big);
		const made = await callsIn((c) => startImport(c, input, NOW));
		// The page is drawn after it: three more calls.
		expect(made.length + 3, made.join(" ")).toBeLessThanOrEqual(25);
		const [photo] = (await world.storage.photos.query({})).items;
		const stored = await photoStore(world.storage.photoChunks).get(photo!.id);
		expect(Buffer.compare(new Uint8Array(await stored!.arrayBuffer()), big)).toBe(0);
		expect(world.library.files.size).toBe(0);
		for (const { data } of (await world.storage.photoChunks.query({ limit: 100 })).items) expect(data.data.length).toBeLessThan(1_000_000);
	});

	it.each([
		["a file that isn't a photo", () => world.library.add("m1", new TextEncoder().encode("GIF89a"), { filename: "a.gif" }), /JPEG, PNG or WebP. “a.gif” wasn't imported. It's still in the Media Library, where anyone/],
		["a photo over 8 MB", () => world.library.add("m1", new Uint8Array(9), { size: 8 * 1024 * 1024 + 1 }), /8 MB/],
		["a missing image", () => world.library.files.clear(), /no longer in the Media Library/],
		["a missing section", () => world.storage.sections.delete("s1"), /section no longer exists/],
		["an update", () => world.storage.sections.put("s1", { ...section, kind: "update", publishedAt: "2026-01-01" }), /section no longer exists/],
	])("refuses %s, and leaves the library alone", async (_what, change, message) => {
		await change();
		const before = world.library.files.size;
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(message);
		expect(world.library.files.size).toBe(before);
		expect(await outcome()).toMatchObject({ photos: 0, chunks: 0, records: 0 });
	});

	it("keeps a phone photo the right way up", async () => {
		world.library.add("m1", jpegWith(40, 30, exif(6)), { mimeType: "image/jpeg" });
		await startImport(ctx(), input, NOW);
		const [photo] = (await world.storage.photos.query({})).items;
		expect(photo!.data).toMatchObject({ width: 30, height: 40, contentType: "image/jpeg" });
		const stored = new Uint8Array(await (await photoStore(world.storage.photoChunks).get(photo!.id))!.arrayBuffer());
		expect(orientationOf(stored, "image/jpeg")).toBe(6);
	});

	it("refuses a sideways photo it can't keep upright, and leaves it in the library", async () => {
		world.library.add("m1", pngWithChunk("eXIf", exif(6)));
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/stored on its side/);
		expect(await outcome()).toEqual(UNTOUCHED);
	});

	it("starts nothing when no retry could be scheduled", async () => {
		await expect(startImport(ctx(dies(await callNumber("cron.schedule"))), input, NOW)).rejects.toThrow();
		expect(await outcome()).toEqual(UNTOUCHED);
	});

	it("refuses the 501st photo", async () => {
		world.storage.photos.count = async () => 500;
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/500 private photos/);
		expect(await outcome()).toEqual(UNTOUCHED);
	});

	it("refuses a second import of the same image while the first is unfinished", async () => {
		await startImport(ctx(dies(await callNumber("photoChunks.putMany"))), input, NOW).catch(() => {});
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/already being imported/);
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
	});
});

describe("interrupted", () => {
	it("cut off at any call, it loses nothing, says so, and finishes on its own", async () => {
		const total = (await callsIn((c) => startImport(c, input, NOW))).length;
		expect(total).toBeGreaterThan(15);
		for (let at = 1; at <= total; at++) {
			await reload();
			await startImport(ctx(dies(at)), input, NOW).catch(() => {});
			const cut = await check(`cut off at call ${at}`);
			if (!cut.records && cut.original) {
				// Before there was a record, so nothing was started.
				expect(cut).toEqual(UNTOUCHED);
				continue;
			}
			// A record always has a try coming.
			expect(world.tasks.size).toBe(1);
			// The scheduled try can be cut off too.
			const { data } = [...world.tasks.values()].at(-1)!;
			for (let again = 2; again <= 12; again += 5) {
				await retryImport(ctx(dies(again)), data, () => NOW).catch(() => {});
				await check(`cut off at call ${at}, then at ${again}`);
			}
			await runSchedule();
			expect(await outcome(), `after being cut off at call ${at}`).toEqual(FINISHED);
		}
	});

	it("keeps trying while the delete fails, further apart each time, with the photo hidden", async () => {
		const remove = world.library.media.delete;
		world.library.media.delete = async () => {
			throw new Error("library down");
		};
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/hasn't finished importing. Its original may still be public/);
		const waits: number[] = [];
		for (let i = 0; i < 13; i++) {
			const [[name, { at, data }]] = [...world.tasks.entries()] as [[string, { at: string; data: unknown }]];
			waits.push((Date.parse(at) - NOW.getTime()) / 60_000);
			world.tasks.clear();
			await retryImport(ctx(), data, () => NOW);
			expect([...world.tasks.keys()]).not.toContain(name);
			expect(await outcome()).toEqual({ original: true, photos: 1, visible: 0, intact: 1, chunks: 1, records: 1 });
		}
		expect(waits).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 1440, 1440, 1440]);
		world.library.media.delete = remove;
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
		expect(world.tasks.size).toBe(0);
	});

	it("doesn't call it deleted while the library still has it", async () => {
		world.library.media.delete = async () => true;
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/hasn't finished/);
		expect(await outcome()).toMatchObject({ visible: 0, records: 1 });
	});

	it("never deletes the original when the copy doesn't read back", async () => {
		const { putMany } = world.storage.photoChunks;
		world.storage.photoChunks.putMany = async (items) => putMany(items.map((i) => ({ ...i, data: { ...i.data, data: "AAAA" } })));
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/hasn't finished/);
		expect(await outcome()).toMatchObject({ original: true, visible: 0, records: 1 });
	});

	it("copies again when the copy lost its bytes before the original went", async () => {
		await startImport(ctx(dies(await callNumber("kv.compareAndSet", 2))), input, NOW).catch(() => {});
		const [record] = await unfinishedImports(ctx());
		expect(record!.phase).toBe("copy");
		await world.storage.photoChunks.delete(`${record!.photoId}:0`);
		expect(await outcome()).toMatchObject({ original: true, photos: 1, intact: 0 });
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
	});

	it("forgets an import whose original was deleted by hand before it was copied", async () => {
		await startImport(ctx(dies(await callNumber("media.readBytes"))), input, NOW).catch(() => {});
		expect(await outcome()).toMatchObject({ photos: 0, records: 1 });
		world.library.files.clear();
		await runSchedule();
		expect(await outcome()).toMatchObject({ photos: 0, chunks: 0, records: 0 });
	});
});

describe("stop", () => {
	it("removes the copy and leaves the original, and a late retry does nothing", async () => {
		await startImport(ctx(dies(await callNumber("kv.compareAndSet", 2))), input, NOW).catch(() => {});
		await stopImport(ctx(), "m1");
		expect(await outcome()).toEqual(UNTOUCHED);
		await runSchedule();
		expect(await outcome()).toEqual(UNTOUCHED);
		await expect(stopImport(ctx(), "m1")).rejects.toThrow(/already finished/);
	});

	it("is refused once the original is being deleted", async () => {
		world.library.media.delete = async () => {
			throw new Error("library down");
		};
		await startImport(ctx(), input, NOW).catch(() => {});
		await expect(stopImport(ctx(), "m1")).rejects.toThrow(/already being deleted/);
		expect(await outcome()).toMatchObject({ intact: 1, records: 1 });
	});

	it("at any moment of a running import, ends with exactly one of the original and the photo", async () => {
		const total = (await callsIn((c) => startImport(c, input, NOW))).length;
		const ends = new Set<string>();
		for (let at = 1; at <= total; at++) {
			await reload();
			const said = await startImport(ctx(async (n) => void (n === at && (await stopImport(ctx(), "m1").catch(() => {})))), input, NOW).then(() => "imported", String);
			await runSchedule();
			const end = await outcome();
			// Never told it's done when the original is still public.
			expect(said, `stopped at call ${at}`).toMatch(end.original ? /wasn't imported: someone stopped|hasn't finished importing/ : /^imported$/);
			expect([FINISHED, UNTOUCHED], `stopped at call ${at}: ${JSON.stringify(end)}`).toContainEqual(end);
			ends.add(JSON.stringify(end));
		}
		expect(ends.size).toBe(2);
	});

	it("cut off while stopping, is finished by the next try", async () => {
		const copied = await callNumber("kv.compareAndSet", 2);
		for (let at = 1; at <= 7; at++) {
			await reload();
			await startImport(ctx(dies(copied)), input, NOW).catch(() => {});
			await stopImport(ctx(dies(at)), "m1").catch(() => {});
			await check(`stopping cut off at call ${at}`);
			await runSchedule();
			// Cut off before it was recorded, the stop never happened.
			expect(await outcome()).toEqual(at <= 2 ? FINISHED : UNTOUCHED);
		}
	});
});

it("two tries at once, wherever they overlap, make one photo", async () => {
	const total = (await callsIn((c) => startImport(c, input, NOW))).length;
	for (let at = 6; at <= total; at++) {
		await reload();
		await startImport(ctx(async (n) => void (n === at && (await retryImport(ctx(), { photoImport: "m1", n: 1 }, () => NOW)))), input, NOW).catch(() => {});
		await runSchedule();
		expect(await outcome(), `overlapping at call ${at}`).toEqual(FINISHED);
	}
});

it("ignores other tasks", async () => {
	for (const data of [null, {}, { id: "b1", chain: "c", until: "x" }, { photoImport: 7, n: 1 }]) await retryImport(ctx(), data, () => NOW);
	expect(world.tasks.size).toBe(0);
});

describe("two runs of one import", () => {
	it("whenever its section is deleted, keeps the original or says it was imported first", async () => {
		const removed = await callNumber("media.delete");
		const total = (await callsIn((c) => startImport(c, input, NOW))).length;
		for (let at = 1; at <= total; at++) {
			await reload();
			const said = await startImport(ctx(async (n) => void (n === at && (await deleteSection(world.storage, photoStore(world.storage.photoChunks), "s1")))), input, NOW).then(() => "imported", String);
			await runSchedule();
			const end = await outcome();
			expect(end, `deleted at call ${at}`).toEqual({ ...UNTOUCHED, original: at < removed });
			if (at < total) expect(said, `deleted at call ${at}`).not.toBe("imported");
		}
	});
	it("never removes a photo another try finished, even when its section has become an update", async () => {
		// The last look at the section, after this run's own row.
		const at = (await callNumber("photos.compareAndSet")) + 1;
		const said = await startImport(ctx(async (n) => {
			if (n !== at) return;
			await resumeImport(ctx(), "m1", NOW);
			await world.storage.sections.put("s1", { ...section, kind: "update", publishedAt: "2026-01-01" });
		}), input, NOW).then(() => "imported", String);
		expect(said).toBe("imported");
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
	});
	it("undoes its copy when the section became an update meanwhile", async () => {
		const at = (await callNumber("photos.compareAndSet")) + 1;
		await expect(startImport(ctx(async (n) => {
			if (n === at) await world.storage.sections.put("s1", { ...section, kind: "update", publishedAt: "2026-01-01" });
		}), input, NOW)).rejects.toThrow(/Updates don't take photos.*still in the Media Library/);
		expect(await outcome()).toEqual(UNTOUCHED);
	});
	it("says so when another try is still at it", async () => {
		const at = await callNumber("kv.compareAndSet", 2);
		await startImport(ctx(dies(at)), input, NOW).catch(() => {});
		world.library.media.delete = async () => { throw new Error("down"); };
		const slow = resumeImport(ctx(async (n) => { if (n === 3) await resumeImport(ctx(), "m1", NOW).catch(() => {}); }), "m1", NOW);
		expect(await slow.catch(String)).toBe("running");
	});
	it("the try that lost leaves the copy alone while the winner's delete is still failing", async () => {
		const at = await callNumber("kv.compareAndSet", 2);
		const remove = world.library.media.delete;
		await startImport(ctx(async (n) => {
			if (n !== at) return;
			world.library.media.delete = async () => { throw new Error("down"); };
			await retryImport(ctx(), { photoImport: "m1", n: 1 }, () => NOW);
		}), input, NOW).catch(() => {});
		expect(await outcome()).toMatchObject({ original: true, intact: 1, records: 1 });
		world.library.media.delete = remove;
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
	});
	it("keeps the bytes when a slower try fails after another finished", async () => {
		const at = await callNumber("photos.query");
		await startImport(ctx(async (n) => {
			if (n !== at) return;
			await retryImport(ctx(), { photoImport: "m1", n: 1 }, () => NOW);
			throw new Error("cut off");
		}), input, NOW).catch(() => {});
		expect(await outcome()).toEqual(FINISHED);
	});
	it("finishes when the original was deleted by hand after it was copied", async () => {
		await startImport(ctx(dies(await callNumber("kv.compareAndSet", 2))), input, NOW).catch(() => {});
		world.library.files.clear();
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
	});
	it("a stopped run leaves a newer import's record", async () => {
		const at = await callNumber("photos.compareAndSet");
		await startImport(ctx(async (n) => {
			if (n !== at) return;
			await stopImport(ctx(), "m1");
			await startImport(ctx(dies(12)), input, NOW).catch(() => {});
		}), input, NOW).catch(() => {});
		expect((await outcome()).records).toBe(1);
		await runSchedule();
		expect(await outcome()).toEqual(FINISHED);
	});
	it("a photo with a chunk missing isn't served, and deleting removes every chunk", async () => {
		const store = photoStore(world.storage.photoChunks);
		await store.put("p", new Uint8Array(4_000_000));
		await world.storage.photoChunks.delete("p:3");
		expect(await store.get("p")).toBeNull();
		await store.delete("p");
		expect(await world.storage.photoChunks.count()).toBe(0);
	});
	it("cuts alt text at 300 characters, and says so when the original is gone", async () => {
		await startImport(ctx(), { ...input, alt: "x".repeat(400) }, NOW);
		expect((await world.storage.photos.query({})).items[0]!.data.alt).toHaveLength(300);
		await reload();
		world.library.media.readBytes = async () => { world.library.files.clear(); throw new Error("x"); };
		await expect(startImport(ctx(), input, NOW)).rejects.toThrow(/so it can't be imported\.$/);
	});
});
