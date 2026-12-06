import { describe, expect, it } from "vitest";

import { verifiedHandleFor } from "../src/appview.js";
import { didFromUser, isDid, normalizeHandle, viewerTier } from "../src/identity.js";

describe("normalizeHandle", () => {
	it("strips @, trims and lowercases", () => {
		expect(normalizeHandle("  @Alice.Bsky.Social ")).toBe("alice.bsky.social");
	});
});

describe("isDid", () => {
	it("accepts plc and web DIDs only", () => {
		expect(isDid("did:plc:abc123")).toBe(true);
		expect(isDid("did:web:example.com")).toBe(true);
		expect(isDid("did:key:z6Mk")).toBe(false);
		expect(isDid("alice.bsky.social")).toBe(false);
	});
});

describe("didFromUser", () => {
	const ON = { siteGuests: true };
	it("takes a site-asserted guest DID from the caller id when the site opts in", () => {
		expect(didFromUser({ id: "did:plc:ewvi7nxzyoun6zhxrhs64oiz", email: "" }, ON)).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
		expect(didFromUser({ id: "did:web:example.com", email: "" }, ON)).toBe("did:web:example.com");
	});
	it("ignores a DID-shaped caller id by default, and never falls back to the email for it", () => {
		expect(didFromUser({ id: "did:plc:ewvi7nxzyoun6zhxrhs64oiz", email: "" })).toBeNull();
		expect(
			didFromUser({ id: "did:plc:ewvi7nxzyoun6zhxrhs64oiz", email: "did-plc-qqqqqqqqqqqqqqqqqqqqqqqq@atproto.invalid" }),
		).toBeNull();
	});
	it("prefers the caller id over the synthetic email when opted in", () => {
		expect(
			didFromUser(
				{ id: "did:plc:ewvi7nxzyoun6zhxrhs64oiz", email: "did-plc-qqqqqqqqqqqqqqqqqqqqqqqq@atproto.invalid" },
				ON,
			),
		).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
	});
	it("ignores ordinary EmDash user ids (ULIDs) and refuses malformed DIDs in the id", () => {
		expect(didFromUser({ id: "01M94WAPPFJJ9YSENVVNDWSSDG", email: "someone@example.com" }, ON)).toBeNull();
		expect(didFromUser({ id: "did:plc:not-base32!", email: "x@example.com" }, ON)).toBeNull();
		// did:plc ids are exactly 24 base32 characters.
		expect(didFromUser({ id: "did:plc:a", email: "" }, ON)).toBeNull();
		expect(didFromUser({ id: "did:plc:ewvi7nxzyoun6zhxrhs64oizz", email: "" }, ON)).toBeNull();
		expect(didFromUser({ email: "did-plc-abc@atproto.invalid" })).toBeNull();
		expect(
			didFromUser({ id: "01M94WAPPFJJ9YSENVVNDWSSDG", email: "did-plc-ewvi7nxzyoun6zhxrhs64oiz@atproto.invalid" }),
		).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
	});
	it("recovers a did:plc from the Atmosphere synthetic email", () => {
		expect(didFromUser({ email: "did-plc-ewvi7nxzyoun6zhxrhs64oiz@atproto.invalid" })).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
	});
	it("recovers an unambiguous did:web", () => {
		expect(didFromUser({ email: "did-web-example.com@atproto.invalid" })).toBe(
			"did:web:example.com",
		);
	});
	it("refuses a did:web whose id contains '-' (':' and '-' are indistinguishable)", () => {
		expect(didFromUser({ email: "did-web-my-site.example@atproto.invalid" })).toBeNull();
	});
	it("returns null for real emails and missing users", () => {
		expect(didFromUser({ email: "someone@example.com" })).toBeNull();
		expect(didFromUser(null)).toBeNull();
		expect(didFromUser(undefined)).toBeNull();
	});
	it("does not accept look-alike domains", () => {
		expect(didFromUser({ email: "did-plc-abc@atproto.invalid.evil.com" })).toBeNull();
	});
});

describe("viewerTier", () => {
	it("maps role and invitation to a tier", () => {
		expect(viewerTier(50, false)).toBe("organizer");
		expect(viewerTier(40, false)).toBe("organizer");
		expect(viewerTier(30, true)).toBe("invited");
		expect(viewerTier(10, true)).toBe("invited");
		expect(viewerTier(10, false)).toBe("public");
		expect(viewerTier(null, false)).toBe("public");
	});
});

describe("verifiedHandleFor", () => {
	const http = (respond: (url: string) => Response | Promise<Response>) => ({
		fetch: async (url: string) => respond(url),
	});

	it("returns the appview handle lowercased", async () => {
		let seen = "";
		const handle = await verifiedHandleFor(
			http((url) => {
				seen = url;
				return Response.json({ did: "did:plc:abc", handle: "Alice.Example" });
			}),
			"did:plc:abc",
		);
		expect(handle).toBe("alice.example");
		expect(seen).toBe(
			"https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=did%3Aplc%3Aabc",
		);
	});
	it("returns null for handle.invalid, non-200, mismatched DID or network errors", async () => {
		expect(
			await verifiedHandleFor(
				http(() => Response.json({ did: "did:plc:abc", handle: "handle.invalid" })),
				"did:plc:abc",
			),
		).toBeNull();
		expect(
			await verifiedHandleFor(http(() => new Response("nope", { status: 404 })), "did:plc:abc"),
		).toBeNull();
		expect(
			await verifiedHandleFor(
				http(() => Response.json({ did: "did:plc:other", handle: "alice.example" })),
				"did:plc:abc",
			),
		).toBeNull();
		expect(
			await verifiedHandleFor(
				http(() => {
					throw new Error("offline");
				}),
				"did:plc:abc",
			),
		).toBeNull();
	});
	it("returns null when no http capability is available", async () => {
		expect(await verifiedHandleFor(undefined, "did:plc:abc")).toBeNull();
	});
});
