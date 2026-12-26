# Sandboxed guest routes: plan (EPG-19)

> **For agentic workers:** use superpowers:executing-plans to work through this
> task by task. Steps use checkboxes.

**Goal:** a sandboxed build of the plugin that serves the guest routes `me`,
`register`, `decline`, `waitlist/join`, `sections` and `attendees`, using the
same shared handlers as the native plugin.

**Architecture:** `sandbox/` is a private workspace package holding the
manifest and a thin entry. Each route is a shared handler from `../src/routes/`
wrapped by `sandboxRoute`, which builds the single context those handlers
expect, checks input, and returns refusals as data.

**Tech stack:** `emdash/plugin`, valibot, `@emdash-cms/plugin-cli` 0.13.9,
`@emdash-cms/plugin-test` 0.2.16, `emdash` 1.8.0 (the versions the spike ran).

## Global constraints

- The native package's behavior, files and tarball don't change.
- Shared modules import only `valibot` and `emdash/plugin` at runtime.
- 128 KB per file, 256 KB total, uncompressed.
- At most 30 bridge calls per request.
- A DID never comes from input. `canSee` is the only visibility check.
  `attendees` is the only public route.
- Capabilities: only what these routes use, so `network:request` with
  `public.api.bsky.app`. Email, DM and media access arrive with the steps that
  need them.
- Nothing is published or deployed. Merging needs Bryan.

## Decisions

1. **Every response carries `ok`.** `{ ok: true, data }` or
   `{ ok: false, error: { code, status, message, details? } }`. The spec only
   defined the failure half; with both, a site checks one field.
2. **Unexpected errors don't leak.** EmDash would pass a thrown message to the
   caller. Private routes log it and return `INTERNAL` / 500 with a generic
   message. The public route throws a generic error instead of returning one,
   because its successful responses are cacheable for a minute.
3. **`siteGuests` is a plugin setting**, a boolean read on each private
   request, honored only when it is exactly `true`. It costs one bridge call.
4. **`publisher` in the manifest is a placeholder.** The schema requires the
   field; the real DID is Bryan's to supply at the listing step. The CLI
   refuses to publish when it doesn't match the signed-in account.
5. **All nine collections are declared now**, so later steps don't change the
   storage contract. `photo_chunks` waits for the photo step.

## Files

| File | Purpose |
|---|---|
| `pnpm-workspace.yaml` | new: lists `sandbox` as a workspace package |
| `sandbox/package.json` | private; `build`, `test`, `typecheck` scripts |
| `sandbox/emdash-plugin.jsonc` | manifest |
| `sandbox/src/plugin.ts` | route table |
| `sandbox/src/route.ts` | `sandboxRoute`, `sandboxStorage` |
| `sandbox/tests/route.test.ts` | wrapper unit tests |
| `sandbox/tests/manifest.test.ts` | manifest matches `STORAGE` and the route rules |
| `sandbox/tests/guest-routes.test.ts` | routes through the real sandbox runner |
| `sandbox/scripts/check-size.mjs` | fails over the size cap |
| `.github/workflows/ci.yml` | build, size check and tests for `sandbox` |
| `docs/superpowers/specs/2026-12-22-sandboxed-registry-design.md` | photo safeguards; response shape |

## Task 1: package and manifest

- [ ] Branch `EPG-19-sandboxed-guest-routes` from updated `main`. Move the Jira
      item to In Progress and log the deciduous goal.
- [ ] Failing `manifest.test.ts`: collection names equal `STORAGE`'s keys with
      camelCase turned into snake_case, and indexes are identical; capabilities
      are exactly `["network:request"]`; hosts are exactly
      `["public.api.bsky.app"]`.
- [ ] Add the package and manifest:

```jsonc
{
	"slug": "gathering",
	// Placeholder until the listing step. Publishing refuses a mismatch.
	"publisher": "did:plc:abcdefghijklmnopqrstuvwx",
	"license": "MIT",
	"author": { "name": "Work-Right" },
	"security": { "url": "https://github.com/Work-Right/emdash-plugin-gathering/security" },
	"description": "Invite-only gatherings: guests register with their atproto account.",
	"capabilities": ["network:request"],
	"allowedHosts": ["public.api.bsky.app"],
	"storage": {
		"invites": { "indexes": ["kind", "did", "handle"] },
		"forms": { "indexes": ["status", "updatedAt"], "uniqueIndexes": ["slug"] },
		"registrations": { "indexes": ["status", "formId", "updatedAt"] },
		"broadcasts": { "indexes": ["createdAt", "channel"] },
		"broadcast_recipients": { "indexes": ["broadcastId", "status", "order"] },
		"sections": { "indexes": ["kind", "position", "publishedAt"] },
		"photos": { "indexes": ["sectionId", "position"] },
		"featured": { "indexes": ["shown", "position"] },
		"waitlist": { "indexes": ["status", "createdAt"] }
	},
	"admin": {
		"settingsSchema": {
			"siteGuests": {
				"type": "boolean",
				"label": "Accept guests signed in by the site",
				"description": "Only if your site's own code verifies each guest's DID before calling this plugin. Leave off otherwise."
			}
		}
	}
}
```

- [ ] Confirm `emdash-plugin validate` accepts it, the root tarball's file list
      is unchanged (`pnpm smoke`), and commit.

## Task 2: the wrapper

- [ ] Failing `route.test.ts`:
      - success gives `{ ok: true, data }`
      - a `GatheringError` gives `ok: false` with its code, status, message and
        details
      - bad input gives `VALIDATION_ERROR` and the handler never runs
      - an unexpected error gives `INTERNAL`, logs the original, and its text is
        not in the response
      - on a public route an unexpected error throws the generic message
      - `user` comes from the route context; a `user` or `did` in input is ignored
      - `siteGuests` is on only for exactly `true`, not `"true"` or `1`
      - `storage.broadcastRecipients` reaches `broadcast_recipients`
- [ ] Implement `sandbox/src/route.ts`:

```ts
import type { PluginContext, SandboxedRouteContext } from "emdash/plugin";
import type { RouteContext } from "emdash";
import type { GenericSchema } from "valibot";

import { GatheringError } from "../../src/errors.js";
import { STORAGE } from "../../src/storage.js";
import { parseInput } from "../../src/validation.js";

const GENERIC = "Something went wrong. Try again.";

/** The registry allows only lowercase letters, digits and underscores in collection names. */
export const collectionName = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Plugin storage under the names the shared modules use. */
export function sandboxStorage(storage: PluginContext["storage"]): PluginContext["storage"] {
	return Object.fromEntries(Object.keys(STORAGE).map((name) => [name, storage[collectionName(name)]])) as PluginContext["storage"];
}

export type SandboxResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: { code: string; status: number; message: string; details?: unknown } };

/**
 * A shared handler as a sandboxed route. Refusals are returned, not thrown:
 * EmDash turns anything a sandboxed route throws into a 400 ROUTE_ERROR.
 */
export function sandboxRoute<T>(
	pick: (opts: { siteGuests: boolean }) => (ctx: RouteContext) => Promise<T>,
	opts: { input?: GenericSchema; public?: boolean } = {},
) {
	return async (route: SandboxedRouteContext, ctx: PluginContext): Promise<SandboxResult<T>> => {
		try {
			// Named fields only: nothing from the request can stand in for the host's `user`.
			const merged = {
				...ctx,
				storage: sandboxStorage(ctx.storage),
				input: opts.input ? parseInput(opts.input, route.input) : route.input,
				request: route.request,
				requestMeta: route.requestMeta,
				user: route.user,
			} as unknown as RouteContext;
			const siteGuests = !opts.public && (await ctx.settings.get<unknown>("siteGuests")) === true;
			return { ok: true, data: await pick({ siteGuests })(merged) };
		} catch (error) {
			if (error instanceof GatheringError) {
				const { code, status, message, details } = error;
				return { ok: false, error: { code, status, message, ...(details === undefined ? {} : { details }) } };
			}
			ctx.log.error("route failed", { error: String(error) });
			// A returned error would be cached with the public route's max-age.
			if (opts.public) throw new Error(GENERIC);
			return { ok: false, error: { code: "INTERNAL", status: 500, message: GENERIC } };
		}
	};
}
```

- [ ] Check in the real runner that spreading `ctx` keeps `kv`, `http`,
      `settings` and `log`. If they're getters on a prototype, name them
      explicitly instead. Commit.

## Task 3: the routes

- [ ] Failing `guest-routes.test.ts` on `createPluginRuntimeTestHost`, using
      seeded storage and `host.http.respond` for the appview:
      - no user: 401 on all five private routes; `attendees` answers
      - uninvited: `me` is `public` with no form; `register` and `decline` are
        403 as data; `sections` is empty
      - invited by handle: the DID gets pinned; register, then `me` shows it
      - deadline passed: refused without a late pass, accepted with one;
        decline still works
      - waitlist: joining works uninvited; an invited guest gets 409 as data
      - `sections` never returns a hidden section or an uncaptioned photo to an
        invited guest
      - `attendees` returns only curated, confirmed people
      - DID-shaped caller: refused with `siteGuests` off, accepted when on
- [ ] Implement `sandbox/src/plugin.ts`:

```ts
import type { SandboxedPlugin } from "emdash/plugin";

import { createSiteHandlers } from "../../src/routes/site.js";
import { createVisitorHandlers, declineInput, registerInput, waitlistJoinInput } from "../../src/routes/visitor.js";
import { sandboxRoute } from "./route.js";

const GUEST = "content:read";
/** Photo storage arrives with the photo step; no route here reads bytes. */
const site = (o: { siteGuests: boolean }) => createSiteHandlers({ ...o, bucket: async () => null });

const plugin: SandboxedPlugin = {
	routes: {
		me: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).me) },
		register: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).register, { input: registerInput }) },
		decline: { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).decline, { input: declineInput }) },
		"waitlist/join": { permission: GUEST, handler: sandboxRoute((o) => createVisitorHandlers(o).waitlistJoin, { input: waitlistJoinInput }) },
		sections: { permission: GUEST, handler: sandboxRoute((o) => site(o).sections) },
		attendees: { public: true, cacheControl: "public, max-age=60", handler: sandboxRoute((o) => site(o).attendees, { public: true }) },
	},
};
export default plugin;
```

- [ ] Add to `manifest.test.ts`: `attendees` is the only public route, and every
      other route declares `content:read`. Commit.

## Task 4: limits

- [ ] Count bridge calls in tests by wrapping `ctx`, for the worst case of each
      route: a guest invited by handle who has a late pass and a stale waitlist
      handle for `me`; 200 people and an empty profile cache for `attendees`;
      100 sections and 300 photos for `sections`. Assert 25 or fewer, leaving a
      margin under 30. If one is over, bound the read in the shared module
      without changing native results.
- [ ] `check-size.mjs`: read every file in `sandbox/dist`, print each size, fail
      above 128 KB for one or 256 KB in total. Commit.

## Task 5: CI, docs, photo safeguards

- [ ] CI: build `sandbox`, check size, run its tests and typecheck.
- [ ] Spec: the response shape above, and in "Photos" the safeguards Bryan
      approved on 2026-12-25:
      1. Before importing, save a record naming the original. Clear it only once
         the delete is confirmed.
      2. Until then the photo stays hidden from guests, marked "import not
         finished".
      3. Scheduled retries of the delete, plus a standing warning naming the file.
      4. Before import, warn that the original's link is public until it finishes.
      5. Tests for a failed delete and an interrupted import, and one that the
         original's URL returns 404 afterwards.

      State what this can't fix: copies already fetched, or knowing whether a
      link was shared.
- [ ] README and CLAUDE.md: what `sandbox/` is, how to run its tests, and that it
      isn't published. The changelog entry waits until it is.
- [ ] Commit.

## Task 6: finish

- [ ] Root and sandbox tests, typecheck and `pnpm smoke`.
- [ ] Install the built plugin on a local scratch EmDash site and call all six
      routes over HTTP: anonymous, uninvited, invited.
- [ ] `/code-review` on the branch, fix findings, open the PR, leave the
      `Handoff:` comment.

Not covered here: Cloudflare's real CPU and call limits aren't enforced locally.
The spike measured photos, identity and broadcasts there, not these routes. A
deployed check needs a separate yes, with what it creates and costs.
