# Sandboxed registry version: design

Approved by Bryan on 2026-12-22 (EPG-15). Checked against EmDash's docs and
source as of 1.8.0. Claims marked **(spike)** are read from docs or source and
had not been run when this was written. The results, and the design changes they
force, are in `2026-12-22-sandbox-spike-findings.md`, which wins where the two
differ.

## Goal

Other EmDash sites can find this plugin in the EmDash registry and install it
from their admin. The registry takes sandboxed plugins only, so the plugin
needs a sandboxed build. The native npm package and buildtreat keep working
unchanged.

Not goals: moving buildtreat to the sandboxed build, or giving sites ready-made
guest pages. A site still writes its own registration and invited-content pages
against the plugin's routes; the listing must say so.

## What the sandbox changes

| Area | Native today | Sandboxed |
|---|---|---|
| Visitor identity | `ctx.user` on private routes | `routeCtx.user` on private routes, same fields. Public routes have none in either format. |
| Site-asserted guests (`siteGuests`) | Option, off by default | A setting, off by default. `handlePluginApiRoute` forwards its caller to sandboxed plugins. **(spike)** |
| Admin UI | React | Block Kit |
| Photo bytes | Site's private R2 bucket | No bindings. Plugin storage (below). |
| Broadcasts | One run sends everything | 30 bridge calls, 50 ms CPU and 30 s per invocation on Cloudflare. Batches (below). |
| DM server | `dmPds` option | `bsky.social` only. Any other host would need `network:request:unrestricted`. |
| Errors | `PluginRouteError` with a status | Returned as data (below) |
| Bundle | npm, no cap | 128 KB per file, 256 KB total, uncompressed |

## Architecture

One repo, two builds:

- `src/` keeps the shared modules (`invites`, `waitlist`, `registrations`,
  `gate`, `csv`, `forms/*`, `messaging/*`, `broadcasts/*`, `site/*`,
  `identity`) and the native entry.
- `sandbox/` holds `emdash-plugin.jsonc`, `src/plugin.ts` (route wrappers), the
  Block Kit pages, and the storage-backed photo bucket.

Shared modules may import `emdash` types only. Two runtime imports have to go:

1. **`PluginRouteError`** becomes our own `GatheringError` (`code`, `status`,
   `message`, `details`). The native wrapper turns it into `PluginRouteError`,
   so native responses don't change. Every sandboxed route answers
   `{ ok: true, data }` or
   `{ ok: false, error: { code, status, message, details? } }`, because a
   sandboxed handler can't choose an HTTP status. An unexpected error is logged
   and answered as `INTERNAL` with a generic message, except on the public
   route, which throws it: its successful answers are cacheable, and a returned
   error would be cached too.
2. **`astro/zod`** is 458 KB of the current 515 KB server bundle; our code is
   69 KB. Shared validation moves to a tree-shakeable validator. The choice is
   made in the spike, by measured size.

The storage collections and indexes are the same in both builds, apart from
one added collection for photo bytes.

## Access rules

Every sandboxed admin page and widget goes through **one** route named `admin`,
and a route has one permission. Editors need the content page; the other pages
show registrant data. So:

- `admin` declares `content:edit_any`.
- The handler maps every page, widget and action to a minimum role and checks
  `routeCtx.user.role` **before** doing anything. Unknown pages and actions are
  refused. A caller with no user (a machine token) is refused.
- A test goes through every page and action as an Editor and expects a refusal
  on everything except invite-only content.

This is the biggest new security risk in the sandboxed build: in the native
one, EmDash enforces Admin per route.

The other rules carry over: a DID is never read from input, `canSee` is the only
visibility check, and `attendees` is the only public route.

## Photos

`PhotoBucket` (`put`/`get`/`delete`) is already the only way photo code reaches
bytes. The sandboxed build adds an implementation over plugin storage.

Import:

1. The organizer uploads to EmDash's Media Library, then picks the image from a
   list on the plugin's content page. Block Kit pages have no file input or
   media picker.
2. The plugin reads the bytes (`media:bytes:read`) and runs the existing
   `preparePhoto`: type from the signature, metadata stripped, size read from
   the stripped bytes. The EXIF orientation is put back on its own, because no
   browser turns the pixels first as in native.
3. It writes the bytes as base64 chunks under 1 MB each, checks they read back,
   then writes the photo row, marked `pending` so nobody sees it. Bytes left
   without a row by a run that died are found through the import's record.
4. Only then does it delete the original (`media:write`), confirms the
   delete, and clears `pending`.

What "confirms" means (found while building it, EPG-24): the library no longer
has the entry. If EmDash then fails to remove the stored file, it logs that and
still answers `true`, and a plugin is never given the public link to check. The
import page says so and tells the organizer how to check the link by hand.

An import can stop halfway, or the delete can fail, and either would leave a
private photo's original public. Safeguards (approved by Bryan, 2026-12-25):

- **A record first.** Before step 2 the plugin saves a record naming the
  original. It's cleared only once the delete is confirmed.
- **Hidden until finished.** While that record exists, guests don't see the
  photo, and the content page marks it "import not finished".
- **Retries and a standing warning.** A scheduled task retries the delete. Until
  it succeeds, the content page shows a warning that names the file.
- **A warning before importing.** The page says the original's link is public
  until the import finishes.
- **Tests** for a failed delete, for an interrupted import, and that the
  original's URL returns 404 after a finished one.

What this can't fix: copies someone already fetched, and knowing whether the
link was shared.

The import page shows a confirmation that names the file and says the original
will be deleted. It must not offer an image that site content already uses.
Whether a plugin can find that out is a spike question; if it can't, the
confirmation says so plainly.

Limits, stated in the UI and the README:

- 8 MB per photo, as in native. It works on Cloudflare, but goes over the CPU
  limit, and many large photos opened at once overload the database
  (`2026-12-26-cloudflare-test-findings.md`).
- Between upload and import, the original is public to anyone who has its URL.
  EmDash serves `/_emdash/api/media/file/<ulid>` without sign-in. A copy that a
  cache or a person fetched in that window can outlive the delete.
- `media:write` and `media:bytes:read` cover the whole library, and the install
  dialog will say so.

Reads are unchanged: `photos/file` checks the section's tier, and the site
proxies it.

## Size caps

Each page of 100 rows is one of the 30 calls Cloudflare allows a request, so a
big enough site would make `sections` or `attendees` fail for everyone. The
sandboxed build therefore caps what a site can hold: 200 sections, 200 updates,
500 photos and 200 shown who's-coming cards (`attendees` already lists at most
200, in both builds). The steps that add creating them (4 to 6)
must refuse the next one with a clear message; cutting the list on read would
hide content silently. `sandbox/tests/limits.test.ts` runs the guest routes at
these sizes. Native has no such caps.

## Broadcasts

The ledger already supports this: recipients are snapshotted, a run holds a
lease, and Retry resumes at the first unsent row.

- Send creates the snapshot, runs the first batch, and schedules a one-shot
  `cron` task for the rest. Each task runs a batch and schedules the next.
- A batch stops on a **call budget**, not a fixed count: it counts bridge calls
  and stops while it can still save its state, release its lease and schedule
  the next task. An email costs about three calls; a DM costs more.
- The worklist query is bounded to one batch rather than reading every row, and
  moves through the snapshot by `order`: each task carries the last `order` it
  handled, and the next batch reads only rows after it. Without that, a few
  permanently bad addresses early in the list would fill every batch, and later
  guests would never be reached. A send reads `pending` rows only; Retry starts
  again from the top and includes `failed` rows, so each is tried once per
  Retry. The chain ends when no row is left after the cursor. Test: more bad
  addresses than fit in one batch, followed by good ones.
- A retryable failure still stops the run. It does not schedule another batch;
  the organizer presses Retry.
- The page shows sent, failed and remaining. A run whose next task was lost
  shows as stalled, with Retry.

How fast batches run depends on how often the site's scheduler fires
**(spike)**.

Built in step 5 (2026-12-25), with these changes:

- **Send sends nothing itself.** It saves the snapshot and schedules the first
  batch, so checking the audience and saving 800 rows stay within one request's
  calls. The first messages go out within about a minute.
- **A row is claimed before its send.** The lease alone isn't enough: a batch
  that dies after a send but before saving it would send again on resume. So
  the row is first saved as "may have arrived" (`UNCONFIRMED`), and its outcome
  replaces that afterwards. A run that dies leaves at most one such row, which
  no run or Retry touches; the organizer can send to that person again. A DM
  whose request got no clear answer ends the same way.
- **One account gets one DM** even when it was invited under two handles, or by
  handle and DID: the first to reach it leaves a marker row under its DID.
- **Batch sizes**: 8 emails, or 4 DMs. No send starts more than 15 seconds into
  a batch, and every request is given up by 26; the hook's timeout is 30.
  EmDash's sandbox drops a request's `signal`, so the batch times them itself.
- **The DM session is kept for an hour**, because Bluesky limits sign-ins per
  account. It's saved encrypted with a key made from the app password, since
  EmDash encrypts secret settings but not plugin state, and only when it looks
  like a generated app password (one a person chose could be guessed). It's
  deleted when the run ends.
- **A batch that gets nowhere** because signing in failed or everything was too
  slow fails, so EmDash runs it again for about half an hour before it shows as
  stopped. A temporary failure of one person's message still stops the run.
- **800 people** at most, from at most 800 invites, registrations and waitlist
  rows. Beyond that, reading them all takes too many calls.
- A lost task shows as stalled after 20 minutes.
- Email batches were measured on Cloudflare
  (`2026-12-26-cloudflare-test-findings.md`): 8 people a minute, and a killed
  batch delayed the rest by 17 minutes. How fast Bluesky answers DMs wasn't. If
  they're slow, the 15-second rule makes batches smaller.

## Admin pages

The same six pages and widget, in Block Kit. The form builder becomes a list of
questions with an edit form for each, and move up/down actions. CSV export: a
Block Kit link can't send the header private routes need, so the spike has to
find a way to download it. If there isn't one, the page shows the rows and the
site-side route remains.

Built in step 4 (2026-12-25) for invites, registrations and the form:

- There is no way to download a file, so the CSV is shown in a text box to copy,
  in parts of at most 60 KB (EmDash refuses a string over 64 KB). The sandboxed
  build has no site-side CSV route.
- Invites go in 200 at a time, in two storage calls.
- The deadline takes a UTC offset: these pages can't read the browser's time zone.
- Buttons and forms carry the page's state. The server checks it, along with the
  role, on every request. Form saves check the revision, so two organizers can't
  overwrite each other.
- EmDash replaces the whole page with an error past 2,000 values or 256 KB, so
  lists show 50 rows and long answer forms are split.

## Spike

Throwaway code on a scratch Cloudflare EmDash site with the real sandbox
runner. It answers:

1. Bundle size with each validator candidate.
2. A signed-in Subscriber, and a site-asserted DID, reaching a sandboxed route.
3. Import, store and serve photos of 1, 3 and 5 MB within the CPU limit.
4. A 25-recipient email broadcast through scheduled batches, with no duplicates.
5. A form editor in Block Kit: add, edit, reorder, conditional visibility.
6. CSV download from a Block Kit page.
7. The plugin id a registry install gets. If it differs from `gathering`, the
   route URLs and storage namespace differ from native too, and a site can't
   switch builds in place.

If 3 or 4 fails, stop and bring the result back to Bryan before building.

## Build order

Each step is its own Jira item and PR:

1. Spike (findings only)
2. Shared modules free of `emdash` and `zod` at runtime; native unchanged
3. Sandboxed guest routes: `me`, `register`, `decline`, `waitlist/join`,
   `sections`, `attendees`
4. Admin: invites, registrations, form
5. Broadcasts
6. Content and photos, who's coming
7. Registry listing, docs, install guide

Steps 4 to 6 can run in parallel once 3 lands. Publishing needs Bryan: his
Atmosphere account is the publisher, and he approves the release.

## Testing

- Existing tests keep running against the shared modules and the native entry.
- New unit tests cover the storage-backed bucket, the call budget, and the role
  check on `admin`.
- CI builds the sandboxed bundle and fails over the size cap.
- End to end on a scratch site for each PR.
