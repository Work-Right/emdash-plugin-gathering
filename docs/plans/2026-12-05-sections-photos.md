# Sections, Private Photos and Who's Coming (Phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- Invited and hidden site sections (and dated updates), with private photos, served only through tier-checked plugin routes.
- An organizer-curated "who's coming" list.
- The buildtreat import, extended to carry all of it.

**Architecture:** Same shape as Phases 1–2:
- pure modules in `src/site/*` over `StorageCollection`;
- route factories in `src/routes/site.ts` with an injectable clock and photo bucket;
- tests on `tests/fake-storage.ts` plus a Map-backed bucket.

Photo bytes live in a private R2 bucket the site binds. The plugin finds it at request time by binding name (an option), through `cloudflare:workers`.

**Tech stack:** TypeScript, `emdash` 1.7.0, `astro/zod`, vitest.

**Ported from buildtreat (read-only):**
- `src/lib/server/site/{tier,sections,photos,strip-metadata,image-size,featured,page}.ts`
- `src/routes/media/site/[id]/+server.ts`
- `src/routes/organizer/retreat/**`
- migrations `0010_site_content.sql` and `0011_site_featured_posts.sql`

## Verified facts (scratch EmDash 1.7.0 site, Cloudflare starter, 2026-12-05)

A throwaway probe plugin, never committed, checked each of these:

1. **R2 from a native plugin.** `const { env } = await import("cloudflare:workers")`, then `env[bindingName]`, returns the site's R2 binding inside a route handler. A second `r2_buckets` entry (`SITE_MEDIA`) in the site's `wrangler.jsonc` was reachable this way, and 300 KB of bytes round-tripped identically.

   EmDash itself uses the same pattern:
   - `packages/plugins/ai-moderation/src/guard.ts` (`await import("cloudflare:workers")`);
   - `packages/cloudflare/src/storage/r2.ts`;
   - `packages/cloudflare/src/plugins/cloudflare-email{,-env}.ts`.

   Descriptor options must be serializable, so the plugin takes the **binding name** (`photosBinding`, default `"SITE_MEDIA"`), not the bucket.
2. **Uploads.** A route declared with `request: { body: "bytes", maxBytes }` gets the raw body as `ctx.input: Uint8Array`, and the query string stays readable on `ctx.request.url`. The host caps bodies at **8 MiB** (`PLUGIN_ROUTE_MAX_BODY_BYTES`): 8,388,608 bytes were accepted, and 8,388,609 got 413 `INVALID_PLUGIN_REQUEST`. That's one photo per request, at buildtreat's 8 MB limit.
3. **Raw responses.** `pluginResponse({ body: { kind: "bytes", value } })` with `response: "raw"` serves the bytes. On a **private** route the host replaces `cache-control` with `private, no-store` and adds `x-content-type-options: nosniff`. The plugin still sets `private, max-age=300`, which the host overrides today.
4. **Every private route needs `X-EmDash-Request: 1`**, GETs included (`authorizePrivatePluginRouteRequest`). A plain request without it gets 403 `CSRF_REJECTED`. **So `<img src="/_emdash/api/plugins/gathering/photos/file?id=…">` cannot load.** The site's islands must `fetch()` with the header and show a `blob:` URL. If that's not acceptable, the alternative is short-lived signed URLs on a public route; that's for Bryan to decide (see "Needs Bryan").
5. **Public routes never see the user.** `ctx.user` is `null` on a `public: true` route even with a signed-in session cookie. A public route therefore can't tier-check. Only data that's public at every tier may be served from one.

## Global constraints

- **Leak risk 1 (spec §6).** The plugin stores **only invited and hidden** sections. Public sections and updates are ordinary EmDash content on the site side. Every section and photo read is tier-checked in plugin code.
- **Leak risk 2.** Photo bytes go only to the private bucket, never the EmDash media library. They're served only by the tier-checked `photos/file` route.
- **Permissions** (`tests/plugin.test.ts` pins every route):
  - Visitor reads use `content:read`, which sets `ctx.user` for any signed-in user. The plugin decides the tier itself.
  - Section and photo editing use `content:edit_any` (Editor, i.e. buildtreat's `DEVELOPER_DIDS`). It's the narrowest real permission for "edit any site content":
    - `sections:manage` is EmDash's unrelated reusable-sections library;
    - `media:*` governs the public media library.
  - Who's-coming **curation** and registrant data stay on the default `plugins:manage` (Admin). Curation lists confirmed registrants by name, which is registrant data, and buildtreat gated it the same way (`requireOrganizerOrGate`, never `requireEditorOrGate`).
  - **One public route, `attendees`.** Who's coming is public at every tier in buildtreat (`page.ts`). It returns only curated, still-confirmed cards whose handle the appview verifies.
- **Fails closed.** A tier lookup error means public. A photo without alt text is shown only to Editors and above. A section's photos are visible only when the section is.
- **Metadata.** Upload bytes are stripped to an allowlist of structural parts before storage. Dimensions come from the stripped bytes. The type comes from the bytes' signature, never a header.
- **Copy.** No venue name, town or photos in anything committed.

## Data model (plugin storage)

| Collection | id | Indexes | Shape |
|---|---|---|---|
| `sections` | uuid | `kind`, `position`, `publishedAt` | `{ title, body, visibility: "invited" \| "hidden", kind: "section" \| "update", publishedAt: YYYY-MM-DD \| null, position, createdAt, updatedAt, updatedBy }` |
| `photos` | uuid (also the R2 key) | `sectionId`, `position` | `{ sectionId, alt, width, height, contentType, position, createdAt }` |
| `featured` | DID | `shown`, `position` | `{ blurb, shown, position, updatedAt }` |

Section edits are optimistic (a stale `revision` returns 409), like forms.

## Files

| File | Responsibility |
|---|---|
| `src/site/tier.ts` | `Visibility`, `canSee(tier, visibility)`, `pageTier(tier)` (the page view never shows hidden content) |
| `src/site/strip-metadata.ts`, `src/site/image-size.ts` | verbatim ports |
| `src/site/sections.ts` | validation, list, create/update (revision), move, delete |
| `src/site/photos.ts` | `sniffPhotoType`, `preparePhoto` (sniff, strip, size), add/list/alt/move/delete, `photoForViewer` |
| `src/site/bucket.ts`, `src/site/cloudflare-env.ts` | `PhotoBucket` interface; `bucketFromEnv(name)` via `cloudflare:workers` |
| `src/site/featured.ts` | `validateBlurb`, `consoleAttendees`, `setFeatured`, `moveFeatured`, `shownAttendees`, `hydrateAttendees` |
| `src/appview.ts` | `+ profilesFor(http, dids)`: batched `app.bsky.actor.getProfiles`, verified handles only |
| `src/routes/site.ts` | `createSiteHandlers({ now, photosBinding, bucket? })`, `siteInputs` |
| `src/import.ts` | `+ sections`, `photos` and `featured` rows (optional, insert-only) |
| `src/index.ts` | new collections, routes, the `photosBinding` option |

## Tasks

Each task: failing tests, then the implementation, then `pnpm vitest run <files>`, then a commit.

1. **Image ports.** Port `strip-metadata` and `image-size` with their tests, adjusted for `noUncheckedIndexedAccess`, and add `sniffPhotoType`. Tests:
   - EXIF, XMP, COM and trailing data are dropped;
   - JFIF thumbnails are refused;
   - an animated WebP is refused;
   - the size is read for all three types;
   - sniffing works by signature.
2. **Tier and sections.** Tests:
   - `canSee` for every tier and visibility pair;
   - validation: title and body limits, update needs a calendar date, `public` refused with "public sections are EmDash content";
   - create puts the section at the end;
   - a stale-revision update returns 409;
   - move renumbers;
   - an update turned back into a section moves to the end;
   - list and updates come back in order.
3. **Photos and bucket.** Tests:
   - `preparePhoto` rejects empty, oversized and unknown input, and strips;
   - add writes the bucket then the row, and an unknown section deletes the object;
   - alt is trimmed and capped at 300 characters;
   - move renumbers within a section;
   - delete removes the row and the object;
   - deleting a section removes its photos first, and is refused when photos exist but there's no bucket;
   - `photoForViewer`: invited sees an invited-section photo with alt; invited can't see hidden or no-alt; organizer sees all; public sees none.
4. **Who's coming.** Tests:
   - only confirmed registrants can be featured;
   - blurbs are at most 140 characters, whitespace collapsed;
   - showing a card puts it at the end;
   - a later decline drops the card from `shownAttendees`;
   - hydration drops anyone without an appview-verified handle, and keeps only https avatars;
   - `profilesFor` batches by 25 and refuses a mismatched DID or `handle.invalid`.
5. **Routes and wiring.** Tests:
   - visitor `sections`: public tier gets nothing, invited tier gets invited sections and captioned photos, Editors get the page view (no hidden content);
   - `photos/file`: the bytes, content-type and cache-control; 404 when not visible; 503 without a bucket;
   - `photos/upload`: bytes plus `?sectionId`, stored stripped; 400 on bad bytes;
   - editor routes;
   - featured routes;
   - public `attendees`;
   - plugin wiring pins every permission, and `attendees` is the only public route.
6. **Import.** Tests:
   - public sections are skipped with a note, and so are their photos;
   - invited and hidden sections map to ids `bt-<id>` and keep position, kind and publish date;
   - photos keep their id (the R2 key);
   - featured rows import;
   - a re-import keeps existing rows.
7. **Docs.** Update the README (sections, photos with the `<img>` constraint, who's coming, binding setup, import shape and the R2 copy) and CLAUDE.md (hot zones: one public route; photo serving).

## Import shape (additions)

All optional; omitted means `[]`.

```ts
sections: Array<{ id: number; title: string; body: string; visibility: "public" | "invited" | "hidden";
                  position: number; updated_at: string; updated_by: string; kind?: "section" | "update"; published_at?: string | null }>;
photos:   Array<{ id: string; section_id: number; alt: string; width: number; height: number;
                  content_type: "image/jpeg" | "image/png" | "image/webp"; position: number; created_at: string }>;
featured: Array<{ did: string; blurb: string; shown: 0 | 1; position: number; updated_at: string }>;
```

**Photo bytes** move separately. The object key is the photo id in both buckets. Either:
- bind the **same** R2 bucket in the new site (`"bucket_name"` of today's `SITE_MEDIA`), so nothing moves; or
- copy the objects for the imported ids bucket to bucket, e.g. `rclone copy r2:<old> r2:<new>` with an R2 rclone remote, or `wrangler r2 object get`/`put` per key.

## Decisions (Bryan, 2026-12-06)

- **Photo URLs:** signed, short-lived URLs on a public route, built with the Phase 5 site islands (chainlink #11), not in this PR. Until then, pages use `fetch()` + `blob:`.
  - The tier-checked `sections` route will hand out an HMAC-signed URL per visible photo. Expiries are rounded to fixed windows (about an hour) so URLs stay cacheable.
  - A public route serves the bytes when the signature checks out, and sets its own cache header.
  - Accepted risk: a forwarded URL works until it expires. That's comparable to a guest saving the image.
- **Curation permission:** who's-coming curation stays Admin-only. Choosing whom to show means seeing who registered, which is registrant data. If Editors ever need to polish blurbs, an Editor route could edit the blurbs of cards that are already shown (and therefore already public).
