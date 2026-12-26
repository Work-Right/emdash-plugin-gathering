import { describe, expect, it } from "vitest";

import { createAdminHandlers } from "../src/routes/admin.js";
import { createSiteHandlers } from "../src/routes/site.js";
import { fakeBucket } from "./fake-bucket.js";
import { fakeCtx, fakeKv, fakeStorage, visitor } from "./fixtures.js";
import { pngWithText } from "./images.js";

const ALICE = "did:plc:ewvi7nxzyoun6zhxrhs64oiz"; // invited
const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"; // signed in, not invited
const EDITOR = { id: "ed", email: "ed@example.com", name: "Ed", role: 40, createdAt: "t0" };
const ADMIN = { id: "admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "t0" };
const BASE = "https://site.test/_emdash/api/plugins/gathering";

function setup(opts: { bucket?: boolean } = {}) {
	const storage = fakeStorage();
	const kv = fakeKv();
	const bucket = fakeBucket();
	const now = () => new Date("2026-12-05T10:00:00Z");
	const site = createSiteHandlers({ now, bucket: async () => (opts.bucket === false ? null : bucket) });
	const admin = createAdminHandlers({ now });
	const ctx = (input: unknown, user: unknown, url?: string) =>
		fakeCtx({
			storage,
			kv,
			user: user as never,
			input,
			handles: { [ALICE]: "alice.test", [BOB]: "bob.test" },
			...(url ? { url } : {}),
		});
	return { storage, kv, bucket, site, admin, ctx };
}

async function seed(s: ReturnType<typeof setup>) {
	await s.admin.invitesAdd(s.ctx({ kind: "allow", entries: [ALICE] }, ADMIN));
	const save = (input: Record<string, unknown>) =>
		s.site.sectionsSave(s.ctx({ id: null, revision: null, body: "", ...input }, EDITOR));
	const invited = await save({ title: "Schedule", visibility: "invited" });
	const hidden = await save({ title: "Draft", visibility: "hidden" });
	const update = await save({ title: "Arrivals", visibility: "invited", kind: "update", publishedAt: "2026-12-03" });
	const upload = (sectionId: string) =>
		s.site.photosUpload(s.ctx(pngWithText(800, 600), EDITOR, `${BASE}/photos/upload?sectionId=${sectionId}`));
	const captioned = (await upload(invited.id)).id;
	const uncaptioned = (await upload(invited.id)).id;
	const hiddenPhoto = (await upload(hidden.id)).id;
	await s.site.photosAlt(s.ctx({ id: captioned, alt: "The room" }, EDITOR));
	await s.site.photosAlt(s.ctx({ id: hiddenPhoto, alt: "Draft photo" }, EDITOR));
	return { invited: invited.id, hidden: hidden.id, update: update.id, captioned, uncaptioned, hiddenPhoto };
}

describe("visitor sections", () => {
	it("invited guests get invited sections, updates and captioned photos only", async () => {
		const s = setup();
		const ids = await seed(s);
		const res = await s.site.sections(s.ctx({}, visitor(ALICE)));
		expect(res.tier).toBe("invited");
		expect(res.sections.map((x) => x.title)).toEqual(["Schedule"]);
		expect(res.sections[0]!.photos).toEqual([{ id: ids.captioned, alt: "The room", width: 800, height: 600, contentType: "image/png" }]);
		expect(res.updates.map((x) => [x.title, x.publishedAt])).toEqual([["Arrivals", "2026-12-03"]]);
	});

	it("a signed-in visitor without an invite gets nothing", async () => {
		const s = setup();
		await seed(s);
		expect(await s.site.sections(s.ctx({}, visitor(BOB)))).toEqual({ tier: "public", sections: [], updates: [] });
	});

	it("Editors see the page as an invited guest would: no hidden sections", async () => {
		const s = setup();
		await seed(s);
		expect((await s.site.sections(s.ctx({}, EDITOR))).sections.map((x) => x.title)).toEqual(["Schedule"]);
	});
});

describe("photos/file", () => {
	const file = (s: ReturnType<typeof setup>, id: string, user: unknown) => s.site.photosFile(s.ctx({ id }, user));

	it("serves the stripped bytes to someone who can see them", async () => {
		const s = setup();
		const ids = await seed(s);
		const res = await file(s, ids.captioned, visitor(ALICE));
		expect(res.status).toBe(200);
		const headers = new Headers(res.headers);
		expect(headers.get("content-type")).toBe("image/png");
		expect(headers.get("cache-control")).toBe("private, max-age=300");
		expect(res.body).toMatchObject({ kind: "bytes" });
		const bytes = (res.body as { value: Uint8Array }).value;
		expect(new TextDecoder().decode(bytes)).not.toContain("camera notes");
	});

	it("404s what the viewer can't see, the same as what doesn't exist", async () => {
		const s = setup();
		const ids = await seed(s);
		for (const [id, user] of [
			[ids.captioned, visitor(BOB)],
			[ids.uncaptioned, visitor(ALICE)],
			[ids.hiddenPhoto, visitor(ALICE)],
			["00000000-0000-4000-8000-000000000000", EDITOR],
			["../etc", EDITOR],
		] as const) {
			expect((await file(s, id, user)).status).toBe(404);
		}
		expect((await file(s, ids.hiddenPhoto, EDITOR)).status).toBe(200);
		expect((await file(s, ids.uncaptioned, EDITOR)).status).toBe(200);
	});

	it("matches a DID invite without asking the appview", async () => {
		const s = setup();
		const ids = await seed(s);
		const offline = fakeCtx({
			storage: s.storage,
			kv: s.kv,
			user: visitor(ALICE) as never,
			input: { id: ids.captioned },
			fetch: async () => {
				throw new Error("no network");
			},
			handles: {},
		});
		let appviewCalls = 0;
		(offline as { http: { fetch: (u: string) => Promise<Response> } }).http.fetch = async () => {
			appviewCalls++;
			throw new Error("appview down");
		};
		expect((await s.site.photosFile(offline)).status).toBe(200);
		expect(appviewCalls).toBe(0);
	});

	it("is 503 without the bucket, but only for a photo the viewer could see", async () => {
		const s = setup();
		const ids = await seed(s);
		const off = createSiteHandlers({ bucket: async () => null });
		expect((await off.photosFile(s.ctx({ id: ids.captioned }, visitor(ALICE)))).status).toBe(503);
		expect((await off.photosFile(s.ctx({ id: ids.hiddenPhoto }, visitor(ALICE)))).status).toBe(404);
	});
});

describe("editor routes", () => {
	it("lists everything for the editor, with revisions and every photo", async () => {
		const s = setup();
		const ids = await seed(s);
		const res = await s.site.sectionsList(s.ctx({}, EDITOR));
		expect(res.sections.map((x) => [x.title, x.visibility])).toEqual([["Schedule", "invited"], ["Draft", "hidden"]]);
		expect(res.sections[0]!.photos.map((p) => p.id)).toEqual([ids.captioned, ids.uncaptioned]);
		expect(res.sections[0]!.revision).toEqual(expect.any(String));
		expect(res.updates).toHaveLength(1);
	});

	it("editing an update without kind keeps it an update with its date", async () => {
		const s = setup();
		const ids = await seed(s);
		const { updates } = await s.site.sectionsList(s.ctx({}, EDITOR));
		await s.site.sectionsSave(
			s.ctx({ id: ids.update, revision: updates[0]!.revision, title: "Arrivals (fixed)", body: "", visibility: "invited" }, EDITOR),
		);
		const after = await s.site.sectionsList(s.ctx({}, EDITOR));
		expect(after.updates.map((u) => [u.title, u.kind, u.publishedAt])).toEqual([["Arrivals (fixed)", "update", "2026-12-03"]]);
	});

	it("saves with the revision read and 409s a stale one", async () => {
		const s = setup();
		const ids = await seed(s);
		const { sections } = await s.site.sectionsList(s.ctx({}, EDITOR));
		const rev = sections[0]!.revision;
		const input = { id: ids.invited, revision: rev, title: "Schedule v2", body: "Day one", visibility: "invited" };
		await s.site.sectionsSave(s.ctx(input, EDITOR));
		await expect(s.site.sectionsSave(s.ctx(input, EDITOR))).rejects.toMatchObject({ status: 409 });
		await expect(s.site.sectionsSave(s.ctx({ ...input, visibility: "public" }, EDITOR))).rejects.toMatchObject({ status: 400 });
	});

	it("moves sections and photos, deletes photos and sections (with their objects)", async () => {
		const s = setup();
		const ids = await seed(s);
		expect(await s.site.sectionsMove(s.ctx({ id: ids.hidden, direction: "up" }, EDITOR))).toEqual({ moved: true });
		expect(await s.site.photosMove(s.ctx({ id: ids.uncaptioned, direction: "up" }, EDITOR))).toEqual({ moved: true });
		expect(await s.site.photosDelete(s.ctx({ id: ids.uncaptioned }, EDITOR))).toEqual({ deleted: true });
		expect(s.bucket.objects.has(ids.uncaptioned)).toBe(false);
		expect(await s.site.sectionsDelete(s.ctx({ id: ids.invited }, EDITOR))).toEqual({ deleted: true });
		expect(s.bucket.objects.has(ids.captioned)).toBe(false);
		await expect(s.site.sectionsDelete(s.ctx({ id: ids.invited }, EDITOR))).rejects.toMatchObject({ status: 404 });
	});

	it("uploads need the bucket and a real photo", async () => {
		const s = setup();
		const ids = await seed(s);
		const up = (bytes: Uint8Array, sectionId: string) =>
			s.site.photosUpload(s.ctx(bytes, EDITOR, `${BASE}/photos/upload?sectionId=${sectionId}`));
		await expect(up(new TextEncoder().encode("not an image"), ids.invited)).rejects.toMatchObject({ status: 400 });
		await expect(up(pngWithText(10, 10), "missing")).rejects.toMatchObject({ status: 404 });
		await expect(s.site.photosUpload(s.ctx(pngWithText(10, 10), EDITOR, `${BASE}/photos/upload`))).rejects.toMatchObject({ status: 400 });

		const off = createSiteHandlers({ bucket: async () => null });
		await expect(off.photosUpload(s.ctx(pngWithText(10, 10), EDITOR, `${BASE}/photos/upload?sectionId=${ids.invited}`))).rejects.toMatchObject({ status: 503 });
		await expect(off.sectionsDelete(s.ctx({ id: ids.invited }, EDITOR))).rejects.toMatchObject({ status: 503 });
	});
});

describe("who's coming", () => {
	async function confirm(s: ReturnType<typeof setup>) {
		const form = await s.admin.formsSave(
			s.ctx(
				{
					id: null,
					revision: null,
					definition: {
						name: "R",
						slug: "r",
						settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
						pages: [{ fields: [{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" }] }],
					},
				},
				ADMIN,
			),
		);
		await s.admin.formsActivate(s.ctx({ id: form.id }, ADMIN));
		const { createVisitorHandlers } = await import("../src/routes/visitor.js");
		await createVisitorHandlers().register(s.ctx({ answers: { name: "Alice" } }, visitor(ALICE)));
	}

	it("Admins curate confirmed registrants; the public list shows appview cards only", async () => {
		const s = setup();
		await seed(s);
		await confirm(s);
		expect((await s.site.featuredList(s.ctx({}, ADMIN))).attendees).toEqual([{ did: ALICE, name: "Alice", handle: "alice.test", shown: false, blurb: "" }]);
		await s.site.featuredSet(s.ctx({ did: ALICE, shown: true, blurb: "Builds feeds" }, ADMIN));
		await expect(s.site.featuredSet(s.ctx({ did: BOB, shown: true }, ADMIN))).rejects.toMatchObject({ status: 400 });

		const pub = await s.site.attendees(s.ctx({}, null));
		expect(pub.attendees).toEqual([{ did: ALICE, handle: "alice.test", displayName: null, avatar: null, blurb: "Builds feeds" }]);
		expect(JSON.stringify(pub)).not.toContain("Alice\"");

		// Profiles are cached; who is shown and still confirmed is re-checked every time.
		await s.storage.featured.put(ALICE, { ...(await s.storage.featured.get(ALICE))!, blurb: "edited in storage" });
		expect((await s.site.attendees(s.ctx({}, null))).attendees[0]!.blurb).toBe("edited in storage");
		const reg = (await s.storage.registrations.get(ALICE))!;
		await s.storage.registrations.put(ALICE, { ...reg, status: "declined" });
		expect((await s.site.attendees(s.ctx({}, null))).attendees).toEqual([]);
	});

	it("remembers people the appview can't verify, so anonymous hits don't refetch them", async () => {
		const s = setup();
		await seed(s);
		await confirm(s);
		await s.site.featuredSet(s.ctx({ did: ALICE, shown: true }, ADMIN));
		const noProfiles = (input: unknown) =>
			fakeCtx({ storage: s.storage, kv: s.kv, user: undefined, input, handles: {} });
		expect((await s.site.attendees(noProfiles({}))).attendees).toEqual([]);
		const cache = await s.kv.get<{ misses: Record<string, number> }>("cache:attendee-profiles");
		expect(Object.keys(cache!.misses)).toEqual([ALICE]);
	});
});

describe("re-running the import after deletes", () => {
	it("doesn't bring back sections or photos an editor deleted", async () => {
		const s = setup();
		const form = await s.admin.formsSave(
			s.ctx(
				{
					id: null,
					revision: null,
					definition: {
						name: "R",
						slug: "r",
						settings: { deadline: null, submitLabel: "Go", declineLabel: "No", confirmationMessage: "" },
						pages: [{ fields: [{ id: "name", type: "text", label: "Name", name: "name", required: true, width: "full" }] }],
					},
				},
				ADMIN,
			),
		);
		const P1 = "11111111-1111-4111-8111-111111111111";
		const P2 = "22222222-2222-4222-8222-222222222222";
		const exported = {
			formId: form.id,
			allowlist: [],
			latePasses: [],
			registrations: [],
			sections: [
				{ id: 2, title: "Schedule", body: "", visibility: "invited", position: 1, updated_at: "t", updated_by: "seed" },
				{ id: 3, title: "Gone", body: "", visibility: "invited", position: 2, updated_at: "t", updated_by: "seed" },
			],
			photos: [
				{ id: P1, section_id: 2, alt: "a", width: 4, height: 3, content_type: "image/png", position: 1, created_at: "t" },
				{ id: P2, section_id: 3, alt: "b", width: 4, height: 3, content_type: "image/png", position: 1, created_at: "t" },
			],
		};
		expect(await s.admin.importData(s.ctx(exported, ADMIN))).toMatchObject({ sections: 2, photos: 2 });
		await s.site.photosDelete(s.ctx({ id: P1 }, EDITOR));
		await s.site.sectionsDelete(s.ctx({ id: "bt-3" }, EDITOR));

		const again = await s.admin.importData(s.ctx(exported, ADMIN));
		expect(again).toMatchObject({ sections: 0, photos: 0 });
		expect(again.notes).toEqual(
			expect.arrayContaining([
				"skipped section 3: deleted since an earlier import",
				`skipped photo ${P1}: deleted since an earlier import`,
			]),
		);
		expect([await s.storage.sections.get("bt-3"), await s.storage.photos.get(P1), await s.storage.photos.get(P2)]).toEqual([null, null, null]);
	});

	it("tombstones before deleting, one key per id, and none for something that doesn't exist", async () => {
		const s = setup();
		const ids = await seed(s);
		s.bucket.failPut = false;
		const failing = createSiteHandlers({
			bucket: async () => ({ ...s.bucket, delete: async () => { throw new Error("R2 down"); } }),
		});
		await expect(failing.sectionsDelete(s.ctx({ id: ids.invited }, EDITOR))).rejects.toThrow("R2 down");
		const keys = (await s.kv.list("import:deleted:")).map((e) => e.key).sort();
		expect(keys).toEqual([`import:deleted:${ids.captioned}`, `import:deleted:${ids.invited}`, `import:deleted:${ids.uncaptioned}`].sort());
		await expect(s.site.photosDelete(s.ctx({ id: "nope" }, EDITOR))).rejects.toMatchObject({ status: 404 });
		expect(await s.kv.list("import:deleted:nope")).toEqual([]);
	});
});
