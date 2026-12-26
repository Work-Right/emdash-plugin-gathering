# Sandboxed admin pages (step 4) plan

**Goal:** the registry build's admin pages for invites, registrations and the
registration form, plus the registrations widget (EPG-22). Step 4 of
`../specs/2026-12-22-sandboxed-registry-design.md`. Broadcasts, content, photos
and who's coming are later steps. Nothing is published or deployed.

**Architecture:** EmDash sends every page, widget and button press to one route,
`admin`. `sandbox/src/admin/route.ts` looks the page up in a table, checks the
caller's role, runs the action, and renders the page again as Block Kit. Pages
hold no server state: what's on screen (list, page of rows, form revision)
travels in button values and form `block_id`s, and is validated on the way back.

## Limits that shape this

| Limit | From | What we do |
| --- | --- | --- |
| 2,000 nodes, 64 KB a string, 256 KB a response | EmDash; anything over is a 502 that replaces the page | Lists show 50 rows. Long answer forms are split. CSV comes in parts of up to 60 KB. A last check swaps an oversized page for a message. |
| 30 bridge calls | Cloudflare | Read one page of rows, not all. Invites are added with `getMany` and `putMany`, 200 at a time. |
| A thrown error replaces the page | EmDash | Refusals are rendered on the page. |
| A form keeps what was typed while its `block_id` is unchanged | EmDash | Same `block_id` after a refusal, a new one after a save. Submitted values are also sent back as initial values, because checkboxes reset on screen. |
| No time zone from the browser | Block Kit | The deadline is a date, a time and a UTC offset. |
| No download | Block Kit | The CSV is shown in a text box to copy. |

## Access

- `admin` declares `content:edit_any`, so step 6 can give Editors the content page.
- Each page has a minimum role, checked before its state or action is read. All
  three pages and the widget need Admin. No user (a machine token) is refused.
- Unknown pages and actions are refused.
- A test runs every page and every action as an Editor and as nobody, and expects
  a refusal and no storage calls.

## Tasks

1. **Shared helpers.** Move the pure form-editing functions out of the React files
   into `src/forms/edit.ts`, and `parseEntries` into `src/invites.ts`. Add
   `addInvitesBatch`. The npm plugin behaves as before.
2. **Route.** `blocks.ts` (builders, node count), `route.ts` (roles, actions,
   state, refusals), manifest pages and widget.
3. **Invites:** allowlist, late passes and waitlist, with add, remove and promote.
4. **Registrations:** counts, list, edit answers, CSV; and the widget.
5. **Form:** list, create, activate; questions (add, edit, move, remove);
   settings; form pages. Every save passes the revision it read.
6. **Checks:** every response goes through EmDash's own validator in tests; bridge
   calls and response size at the largest sizes; a browser run on a local site.
7. **Docs:** README, CLAUDE.md, design spec.
