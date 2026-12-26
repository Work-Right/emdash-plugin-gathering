import { describe, expect, it, vi } from "vitest";

import { didsForHandles } from "../src/appview.js";

const answering = (body: unknown, status = 200) => ({ fetch: vi.fn(async (_url: string) => Response.json(body, { status })) });

describe("didsForHandles", () => {
	it("asks once, and keeps only handles it asked for and the appview verified", async () => {
		const http = answering({
			profiles: [
				{ did: "did:plc:a", handle: "A.example" },
				{ did: "did:plc:b", handle: "handle.invalid" },
				{ did: "did:plc:c", handle: "someone-else.example" },
				null,
			],
		});
		expect([...(await didsForHandles(http, ["a.example", "b.example"]))]).toEqual([["a.example", "did:plc:a"]]);
		expect(http.fetch).toHaveBeenCalledTimes(1);
	});

	it("comes back empty rather than failing", async () => {
		for (const http of [answering({}, 500), answering(null), answering({ profiles: "x" }), { fetch: async () => Promise.reject(new Error("down")) }]) {
			expect((await didsForHandles(http, ["a.example"])).size).toBe(0);
		}
		const none = answering({});
		await didsForHandles(none, []);
		expect(none.fetch).not.toHaveBeenCalled();
	});
});
