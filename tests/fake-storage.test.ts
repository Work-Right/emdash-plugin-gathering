import { describe, expect, it } from "vitest";

import { createFakeCollection } from "./fake-storage.js";

interface Doc {
	kind: string;
	n: number;
	tag?: string | null;
}

describe("fake StorageCollection", () => {
	it("round-trips put/get and reports existence", async () => {
		const c = createFakeCollection<Doc>();
		await c.put("a", { kind: "x", n: 1 });
		expect(await c.get("a")).toEqual({ kind: "x", n: 1 });
		expect(await c.exists("a")).toBe(true);
		expect(await c.get("missing")).toBeNull();
	});

	it("returns copies, not live references", async () => {
		const c = createFakeCollection<Doc>();
		await c.put("a", { kind: "x", n: 1 });
		const got = await c.get("a");
		got!.n = 99;
		expect((await c.get("a"))!.n).toBe(1);
	});

	it("filters by equality and orders", async () => {
		const c = createFakeCollection<Doc>();
		await c.putMany([
			{ id: "a", data: { kind: "x", n: 1 } },
			{ id: "b", data: { kind: "y", n: 2 } },
			{ id: "c", data: { kind: "x", n: 3 } },
		]);
		const res = await c.query({ where: { kind: "x" }, orderBy: { n: "desc" } });
		expect(res.items.map((i) => i.id)).toEqual(["c", "a"]);
		expect(res.hasMore).toBe(false);
	});

	it("pages with limit and cursor", async () => {
		const c = createFakeCollection<Doc>();
		await c.putMany(
			Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, data: { kind: "x", n: i } })),
		);
		const p1 = await c.query({ orderBy: { n: "asc" }, limit: 2 });
		expect(p1.items.map((i) => i.data.n)).toEqual([0, 1]);
		expect(p1.hasMore).toBe(true);
		const p2 = await c.query({ orderBy: { n: "asc" }, limit: 2, cursor: p1.cursor });
		expect(p2.items.map((i) => i.data.n)).toEqual([2, 3]);
		const p3 = await c.query({ orderBy: { n: "asc" }, limit: 2, cursor: p2.cursor });
		expect(p3.items.map((i) => i.data.n)).toEqual([4]);
		expect(p3.hasMore).toBe(false);
		expect(p3.cursor).toBeUndefined();
	});

	it("clamps limit to 100", async () => {
		const c = createFakeCollection<Doc>();
		await c.putMany(
			Array.from({ length: 150 }, (_, i) => ({ id: `d${i}`, data: { kind: "x", n: i } })),
		);
		const res = await c.query({ limit: 500 });
		expect(res.items).toHaveLength(100);
		expect(res.hasMore).toBe(true);
	});

	it("supports in, range, startsWith and null filters", async () => {
		const c = createFakeCollection<Doc>();
		await c.putMany([
			{ id: "a", data: { kind: "alpha", n: 1, tag: null } },
			{ id: "b", data: { kind: "beta", n: 5 } },
			{ id: "c", data: { kind: "alpine", n: 9, tag: "t" } },
		]);
		const ids = async (where: Record<string, unknown>) =>
			(await c.query({ where: where as never })).items.map((i) => i.id).sort();
		expect(await ids({ kind: { in: ["alpha", "beta"] } })).toEqual(["a", "b"]);
		expect(await ids({ n: { gte: 5 } })).toEqual(["b", "c"]);
		expect(await ids({ kind: { startsWith: "alp" } })).toEqual(["a", "c"]);
		expect(await ids({ tag: null })).toEqual(["a", "b"]);
	});

	it("compareAndSet creates only when absent and rejects stale revisions", async () => {
		const c = createFakeCollection<Doc>();
		const first = await c.compareAndSet("a", null, { kind: "x", n: 1 });
		expect(first.applied).toBe(true);
		expect((await c.compareAndSet("a", null, { kind: "x", n: 2 })).applied).toBe(false);
		const v = await c.getVersioned("a");
		expect(v!.revision).toBe(first.applied ? first.revision : "");
		const second = await c.compareAndSet("a", v!.revision, { kind: "x", n: 3 });
		expect(second.applied).toBe(true);
		expect((await c.compareAndSet("a", v!.revision, { kind: "x", n: 4 })).applied).toBe(false);
		expect((await c.get("a"))!.n).toBe(3);
	});

	it("updateIf applies only when the guard matches", async () => {
		const c = createFakeCollection<Doc>();
		await c.put("a", { kind: "x", n: 1, tag: null });
		expect(await c.updateIf("a", { where: { tag: "nope" }, set: { n: 5 } })).toEqual({
			applied: false,
		});
		expect((await c.get("a"))!.n).toBe(1);
		const ok = await c.updateIf("a", { where: { tag: null }, set: { tag: "t" }, delta: { n: { inc: 2 } } });
		expect(ok).toEqual({ applied: true, data: { kind: "x", n: 3, tag: "t" } });
		expect(await c.updateIf("missing", { where: {}, set: { n: 1 } })).toEqual({ applied: false });
	});

	it("counts with a where clause and deletes", async () => {
		const c = createFakeCollection<Doc>();
		await c.putMany([
			{ id: "a", data: { kind: "x", n: 1 } },
			{ id: "b", data: { kind: "y", n: 2 } },
		]);
		expect(await c.count({ kind: "x" })).toBe(1);
		expect(await c.delete("a")).toBe(true);
		expect(await c.delete("a")).toBe(false);
		expect(await c.count()).toBe(1);
	});

	it("enforces declared unique indexes", async () => {
		const c = createFakeCollection<{ slug: string }>({ uniqueIndexes: ["slug"] });
		await c.put("a", { slug: "s" });
		await expect(c.put("b", { slug: "s" })).rejects.toThrow(/unique/i);
		await c.put("a", { slug: "s" });
	});
});
