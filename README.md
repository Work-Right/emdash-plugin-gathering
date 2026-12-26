# emdash-plugin-gathering

Invite-only gatherings for [EmDash CMS](https://github.com/emdash-cms/emdash). Guests sign in with their atproto account, and those without an invite can join a waitlist. Organizers keep an invite list, promote people off the waitlist, build the registration form, export the registrations, and message guests by email or Bluesky DM. Invited guests see sections and photos nobody else can, and the site can show who's coming.

It's a **native** EmDash plugin (in-process), installed from npm rather than the EmDash registry. It uses React admin pages and a private R2 bucket for photos, which sandboxed plugins can't.

| Area | Status |
|---|---|
| Invites, late passes, waitlist, registration form engine, registrations, CSV export, buildtreat import | Done |
| Broadcasts (email and Bluesky DM) | Done |
| Invited and hidden sections, private photos, who's coming | Done |
| Admin pages in EmDash's admin | Done |

## Install

```sh
pnpm add emdash-plugin-gathering
```

The plugin's peers are the ones an EmDash site already has (`emdash`, `astro`, `react`, `@cloudflare/kumo`, `@phosphor-icons/react`). Node 22.16 or newer.

```js
// astro.config.mjs
import { gatheringPlugin } from "emdash-plugin-gathering";
import { atproto } from "@emdash-cms/auth-atproto";
import comail from "emdash-plugin-comail";

export default defineConfig({
	integrations: [
		emdash({
			authProviders: [atproto({ allowedDIDs: ["did:plc:…", "did:plc:…"] })],
			plugins: [
				gatheringPlugin(), // options: { dmPds: "https://your.pds.example", photosBinding: "SITE_MEDIA" }
			],
			sandboxed: [comail], // any EmDash email provider works
		}),
	],
});
```

**Email.** The example sends through [`emdash-plugin-comail`](https://github.com/Work-Right/emdash-plugin-comail) 0.2:

```sh
pnpm add emdash-plugin-comail@0.2.0
```

- comail 0.2 needs `emdash-plugin-gathering` 0.6.0 or later. With an older version, one refused address stops a whole broadcast.
- `sandboxed` needs a [sandbox runner](https://docs.emdashcms.com/deployment/plugin-sandbox/). Without one, EmDash doesn't load comail and the site can't send email, so put `comail` in `plugins` instead.
- Set the API key, account DID and From address under **Admin → Plugins → comail**. No email goes out until all three are set. To have broadcasts sent as broadcasts rather than transactional mail, add `gathering: broadcast` to its Categories.
- Coming from comail 0.1, where the From address was in `astro.config.mjs`? Follow [its upgrade steps](https://github.com/Work-Right/emdash-plugin-comail#upgrading-from-01) before you deploy.

Capabilities:
- `network:request`, for two hosts:
  - `public.api.bsky.app`, to look up the handle the appview has verified for a DID;
  - the DM sender's PDS (`dmPds`, default `https://bsky.social`), for Bluesky DMs.
- `email:send`, for email broadcasts through `ctx.email`. The plugin doesn't care which transport sends the mail; it uses whichever email provider the site has active. [`emdash-plugin-comail`](https://github.com/Work-Right/emdash-plugin-comail) is one option.

Private photos need an R2 bucket bound to the site. Plugin options must be serializable, so the plugin takes the binding's **name** (`photosBinding`, default `SITE_MEDIA`) and looks the bucket up per request through `cloudflare:workers`:

```jsonc
// wrangler.jsonc: a second bucket, never EmDash's media bucket
"r2_buckets": [
	{ "binding": "MEDIA", "bucket_name": "my-site-media" },
	{ "binding": "SITE_MEDIA", "bucket_name": "my-site-private-photos" }
]
```

Without the binding, photo upload and delete return 503 and the photo route returns 503. Section editing still works.

Settings (Admin → Plugins → gathering):
- `dmHandle`: the handle broadcast DMs are sent from.
- `dmAppPassword`: a secret, encrypted with `EMDASH_ENCRYPTION_KEY`. Create it on that account with **"Allow access to your direct messages"** checked.

## Admin pages

The plugin adds a **Gathering** folder to EmDash's admin sidebar, under Plugins, plus a dashboard widget.

| Page | Who | What |
|---|---|---|
| Invites | Admin | Allowlist and late passes. Paste handles or DIDs in bulk; skipped entries are listed. Remove asks first. Below them, the **Waitlist**: who asked in, with their email. **Promote** (confirmed) adds an allow invite for that DID; **Remove** (confirmed) takes the entry off the list and leaves any invite alone. |
| Registrations | Admin | Counts and the ledger. **Edit** opens a per-registrant editor built from the form; field errors show in place. **Download CSV** fetches the export with `apiFetch`. |
| Registration form | Admin | The form builder, adapted from `@emdash-cms/plugin-forms` (see License). Saving uses the revision you opened; if someone else saved first, a banner offers their version. **Make active** is a separate, confirmed action. |
| Broadcasts | Admin | Compose email or a Bluesky DM: audience (with per-channel counts), people added by hand, and a test send. Each new message carries one `requestId`, so a resubmit can't send twice. History shows each recipient's status, with **Retry**. |
| Invite-only content | Editor | Sections and dated updates, plus their photos. Reorder with buttons, and saving uses the revision. Photos upload one file per request, are checked against 8 MB and the allowed types before sending, and preview through `apiFetch`. |
| Who's coming | Admin | Show confirmed registrants on the site, write their blurbs (140 characters, live counter) and order the cards. |
| Widget: Registrations | Admin | The active form's confirmed and declined counts. |

**EmDash shows plugin pages to every admin user, whatever their role.** Plugin nav items carry no minimum role, and the plugin page route has no role guard (checked on 1.7.0, both in the source and in a browser). So an Editor sees all six pages in the sidebar. Each Admin-only page reads the user's role from `/_emdash/api/auth/me` and shows "You don't have access to this page" instead of the tools. The routes refuse Editors with 403 either way.

Requirements: the pages use the components and versions EmDash's admin ships (`@cloudflare/kumo` 2.19, `@phosphor-icons/react` 2.1, React 18 or 19). These are peer dependencies that a normal EmDash install already provides. The admin's stylesheet is precompiled, so the pages use only Tailwind classes it defines.

Accessibility: every input has a label, errors are announced (`role="alert"`), progress is announced politely (`role="status"`), and reordering uses buttons with names like "Move Schedule up".

## Identity model

Every decision is keyed by **DID**. `didFromUser()` gets it from one of two places:

- **A guest signed in by the site itself (opt-in, recommended).** Atmosphere Login asks for broad account access (`atproto transition:generic`), only admits listed accounts, and always lands in the admin. A site can instead run its own identity-only atproto OAuth (`scope: "atproto"`) for guests, register the plugin with `gatheringPlugin({ siteGuests: true })`, and call the plugin's guest routes **in-process**:
  ```ts
  import { withEmDashRuntime } from "emdash/middleware";
  await withEmDashRuntime((rt) =>
  	rt.handlePluginApiRoute("gathering", "GET", "/me", request, {
  		id: verifiedDid, // the caller id IS the DID
  		email: "",
  		name: handle,
  		role: 10,
  		createdAt: new Date(),
  	}),
  );
  ```
  With `siteGuests: true`, the plugin trusts a DID-shaped caller id because it can't be forged from a browser: EmDash's HTTP dispatch sets the caller only from a real EmDash session, and EmDash user ids are ULIDs, never DIDs. Only server code in the site's own worker can supply one, so **only turn it on if every in-process call you write passes a DID it verified itself.** Without the option, a DID-shaped caller id is ignored. buildersretre.at does this; see its `emdash/` folder.
- **An Atmosphere Login user.** EmDash doesn't expose a user's linked atproto DID to plugins yet. Atmosphere Login stores atproto users with the synthetic email `did-<method>-<id>@atproto.invalid`, so `didFromUser()` recovers the DID from that.
  - `did:plc` always works.
  - A `did:web` whose id contains `-` can't be recovered unambiguously, so it's refused.
- **Never add `atproto.invalid` to EmDash's self-signup allowed domains.** Only Admins can change a user's email, so the synthetic address is trustworthy as long as that rule holds.
- **Invites can be a DID or a handle.**
  - A handle invite matches only the **appview-verified** handle, never the handle a PDS claims.
  - On first use, the handle invite is **pinned** to the guest's DID.
  - A handle pinned to one DID never matches another.
- **Late passes** let one person register past the form's deadline, whether or not they're on the allowlist.
- **The waitlist** is for signed-in guests with neither an invite nor a late pass. See [Waitlist](#waitlist).
- **Roles:**
  - Editors and Admins get the organizer tier: they see hidden sections and uncaptioned photos.
  - Editing site sections and photos needs `content:edit_any` (Editor). That's the role for people who write site copy but must not see registrant data (buildtreat's `DEVELOPER_DIDS`).
  - Registrant data and the organizer routes need `plugins:manage` (Admin). This includes who's-coming curation, which lists confirmed registrants by name.

## Routes

All routes live under `/_emdash/api/plugins/gathering/`. Every route except `attendees` is private. EmDash requires the `X-EmDash-Request: 1` header on private routes for **every** method, GET included.

| Route | Who | Input | Returns |
|---|---|---|---|
| `me` | signed-in (`content:read`) | — | `{ did, handle, tier, invited, latePass, gate, form, registration, waitlist }`. `form` and `registration` are only sent to organizers and to guests with an invite or a late pass (a late pass alone counts). `waitlist` is `"member"` while the guest has a waiting waitlist entry and no invite, else `"none"`. |
| `register` | signed-in + invited | `{ answers }` | `{ registration }`. Errors: 400 `{ errors }`, 403 when not invited or the deadline has passed, 404 when no form is active. |
| `decline` | signed-in + invited | `{}` | `{ registration }`. Declining stays open after the deadline. |
| `waitlist/join` | signed-in, not invited | `{ email }` | `{ waitlist: "member", entry }`. Rejoining updates the email. Errors: 400 bad email, 409 already invited (allowlist or late pass). |
| `invites/list` | Admin | `{ kind: "allow" \| "latePass" }` | `{ invites }` |
| `invites/add` | Admin | `{ kind, entries: string[] }` | `{ added, skipped }` |
| `invites/remove` | Admin | `{ id }` | `{ removed }` |
| `waitlist/list` | Admin | — | `{ entries, counts: { waiting, promoted } }`, oldest first |
| `waitlist/promote` | Admin | `{ did }` | `{ entry, invite: "added" \| "existing" }`. Adds an `allow` invite for the DID unless it already holds an invite, then marks the entry promoted. 404 when not on the list. |
| `waitlist/remove` | Admin | `{ did }` | `{ removed }`. Any invite stays. |
| `forms/list` | Admin | — | `{ forms, activeFormId }` |
| `forms/get` | Admin | `{ id }` | `{ id, form, revision }` |
| `forms/save` | Admin | `{ id \| null, definition, revision \| null }` | `{ id, revision }`. An update must pass the `revision` it read from `forms/get` (400 without one). Returns 409 when the revision is stale or the slug is taken. |
| `forms/activate` | Admin | `{ id }` | Makes this the single active form and closes the previous one. |
| `registrations/list` | Admin | `{ formId? }` | `{ formId, form, registrations, counts }` |
| `registrations/edit` | Admin | `{ did, answers }` | Organizer correction. A patch: answers left out keep their stored values, and `""` or `null` clears one. Never changes status or agreements. On a declined registration, required fields may stay empty (only answers given are checked). |
| `registrations/export` | Admin | `{ formId? }` | CSV (a raw response), with a formula-injection guard |
| `import` | Admin | buildtreat export (see below) | `{ invites, latePasses, registrations, sections, photos, featured, waitlist, kept, notes }` |
| `broadcasts/audiences` | Admin | — | `{ people, audiences, channels: { email, dm } }`. `audiences` gives per-channel recipient counts. `channels` says which channels can send right now. |
| `broadcasts/send` | Admin | `{ channel: "email" \| "dm", audience \| null, extras: string[], subject?, body, requestId? }` | `{ id, run: { sent, failed, stopped }, message }`. `requestId` is an idempotency key: make one per compose. It becomes the broadcast id, so a double click or resubmit returns 409 instead of sending twice. Errors: 400 (validation, unusable extras in `details.bad`, nobody to send to), 409, 503 when the channel isn't configured, 502 when DM sign-in fails. |
| `broadcasts/retry` | Admin | `{ id }` | Same as `send`. Errors: 404, 400 when nothing is left to send, 409 while another run holds the broadcast. |
| `broadcasts/test` | Admin | `{ channel, to, subject?, body }` | `{ message }`. Sends one message to an address or handle and records nothing. |
| `broadcasts/list` | Admin | — | `{ broadcasts }`: newest first, each with `counts` (`pending`, `sent`, `failed`). |
| `broadcasts/get` | Admin | `{ id }` | `{ broadcast }` with every recipient row (status, error code, detail). |
| `sections` | signed-in (`content:read`) | — | `{ tier, sections, updates }`. This is the invited view: invited sections with their captioned photos, plus invited updates. Visitors without an invite get empty lists. Editors see the same page view, with no hidden content. |
| `photos/file` | signed-in (`content:read`) | `?id=` | The photo's bytes (a raw response) if the viewer may see it; otherwise 404. 503 without the bucket. |
| `sections/list` | Editor (`content:edit_any`) | — | `{ sections, updates }`: everything, including hidden content. Each entry has its `revision` and every photo. |
| `sections/save` | Editor | `{ id \| null, revision \| null, title, body, visibility: "invited" \| "hidden", kind?: "section" \| "update", publishedAt? }` | `{ id, revision }`. Errors: 400 (validation, `public`, or an update without its revision), 404, 409 on a stale revision. |
| `sections/move` | Editor | `{ id, direction: "up" \| "down" }` | `{ moved }` |
| `sections/delete` | Editor | `{ id }` | `{ deleted }`. Deletes the section's photos (rows and objects) first. Returns 503 when the section has photos and there's no bucket. |
| `photos/upload` | Editor | raw image bytes, `?sectionId=` | `{ id, width, height, contentType }`. One photo per request, up to 8 MiB (EmDash's route body cap). Errors: 400, 404, 503. |
| `photos/alt` | Editor | `{ id, alt }` | `{ updated }`. Alt text is trimmed and capped at 300 characters. |
| `photos/move` | Editor | `{ id, direction }` | `{ moved }` |
| `photos/delete` | Editor | `{ id }` | `{ deleted }` |
| `featured/list` | Admin | — | `{ attendees: [{ did, name, shown, blurb }], blurbMax }`: confirmed registrants, shown cards first. |
| `featured/set` | Admin | `{ did, shown?, blurb? }` | `{ card }`. Only confirmed registrants qualify, and blurbs are at most 140 characters. |
| `featured/move` | Admin | `{ did, direction }` | `{ moved }` |
| `attendees` | **public** | — | `{ attendees: [{ did, handle, displayName, avatar, blurb }] }`: who's coming. |

## Registration forms

A definition lists pages of fields. The field model follows [`@emdash-cms/plugin-forms`](https://github.com/emdash-cms/emdash/tree/main/packages/plugins/forms) (MIT). Fields have a type, label, `name`, `required`, `options`, length and range validation, and an optional `condition` (`eq` / `neq` / `filled` / `empty`) that refers to an **earlier** field.

Differences from plugin-forms:

- **`agreement`**: a document (`title`, markdown `body`, `version`) the guest must accept. The version they accepted is recorded per registration.
- **`heading`**: display only.
- **No `file` fields.**
- **No regex `pattern` validation.** Organizer-written regexes would run on visitor input inside the site's Worker, and there's no reliable way to rule out catastrophic backtracking.

```json
{
	"name": "Registration",
	"slug": "registration",
	"settings": {
		"deadline": "2027-03-01T07:59:59Z",
		"submitLabel": "I'm in",
		"declineLabel": "Can't make it",
		"confirmationMessage": "See you there."
	},
	"pages": [
		{
			"fields": [
				{ "id": "name", "type": "text", "label": "Name", "name": "name", "required": true, "width": "full" },
				{ "id": "travel", "type": "radio", "label": "Getting there", "name": "travel_mode", "required": false, "width": "full",
				  "options": [{ "label": "Flying", "value": "flying" }, { "label": "Driving", "value": "driving" }] },
				{ "id": "flight", "type": "text", "label": "Flight", "name": "travel_details", "required": false, "width": "full",
				  "condition": { "field": "travel_mode", "op": "eq", "value": "flying" } },
				{ "id": "waiver", "type": "agreement", "label": "Waiver", "name": "waiver", "required": true, "width": "full",
				  "agreement": { "title": "Liability waiver", "body": "…", "version": "2027-01-01" } }
			]
		}
	]
}
```

How saving and answering behave:
- **Saving bumps the form's `version`.** Each registration records the version it answered.
- **Hidden fields are dropped.** A field hidden by its condition is neither required nor stored, and unknown keys are ignored.
- **One registration per guest.** Registrations are keyed by DID, one per gathering. If you activate a different form, a guest's next confirm or decline moves their registration to it. `registrations/list` and the export show the registrations whose `formId` matches.

## Broadcasts

An organizer picks a channel and an audience, can add people by hand, and writes the message.

**Audiences** come from the invite list and the **active** form's registrations:

| Audience | Who |
|---|---|
| `invited` | Everyone with an invite or a late pass |
| `confirmed` | Confirmed registrations, including people since removed from the invite list |
| `declined` | Declined registrations |
| `no_response` | Invited, with no registration on the active form |
| `waitlist` | A waiting waitlist entry and no invite |

`audience: null` sends to the hand-added people only.

**Hand-added people** (`extras`) can be:
- anyone the plugin knows, by DID, handle or `key` (from `broadcasts/audiences`), on either channel;
- a new email address, on email only (a known person with no address is refused, not silently dropped);
- a new handle or DID, on DM only.

**Channels:**
- **Email** goes to the address in the registration's email field, or else the one given when joining the waitlist (promoted or not). A form marks that field with `settings.emailField` (the `name` of an `email`-type field). If it's unset, the form's first `email` field is used. People without a usable address are left out, and a shared address gets one copy. Invitees who never registered (and never joined the waitlist) have no address, so use DMs to nudge them.
- **Bluesky DM** reaches anyone with a DID or a handle, registered or not.
  - A handle invite that isn't pinned yet is resolved to a DID through the sender's PDS when the message goes out. If it doesn't resolve, that recipient fails with `UNRESOLVED_HANDLE`.
  - One DM per account: if a handle row resolves to an account another row already reached, it's marked `DUPLICATE`.
  - DMs have no subject and a cap of 1000 graphemes.
  - Links become tappable.
  - The recipient must accept DMs from the sender. Otherwise the chat service refuses with `MessagesDisabled` or `NotFollowedBySender`.

**Sending:**
- Recipients are **snapshotted** when the broadcast is created, with one ledger row per recipient.
- Messages go out **one at a time**:
  - A hard failure (a bad address, a refused DM) marks that row `failed`, and the run continues.
  - The first **retryable** failure (rate limit, a provider or PDS outage, an expired token) stops the run.
- `broadcasts/retry` resumes from that point. It sends every row that hasn't been sent, including failed ones.
- A run holds a lease on its broadcast and renews it before every send. Retry is refused (409) while another run holds the lease. A run that has died stops blocking Retry 10 minutes after its last heartbeat. A run that has lost its lease stops (`LEASE_LOST`) without touching the next row.
- A DM broadcast signs in **before** it snapshots, so a wrong app password never leaves a broadcast behind.
- **One row can't hold up the run forever.** Each row counts its attempts. Its 3rd failed attempt, even a retryable one, marks it `failed` ("gave up after 3 attempts"), and the run moves on. This covers a provider that throws a plain error for an address that will never work. Retry still tries failed rows once each, so a row given up on during an outage goes out once the outage ends.
- **Delivery is at-least-once.** A row is marked `sent` after the transport accepts the message. If the Worker dies between the two (or a comail call times out after comail took the mail), the row stays pending, and a later Retry sends it again. None of the transports offers a way to dedupe:
  - EmDash's `EmailMessage` has no idempotency key;
  - comail's Send API has none;
  - `chat.bsky.convo.sendMessage` takes only `convoId` and the message.

  So a recipient can, rarely, get a message twice. They never miss one silently.

**Email providers and failures.** `ctx.email.send()` resolves when the message is delivered and throws when it isn't.
- By default the plugin treats a thrown error as retryable.
- No provider at all (or one that disappears mid-run) is `NOT_CONFIGURED`, which also stops the run.
- A provider can mark a permanent, per-recipient refusal by throwing an error with `retryable: false`, plus an optional string `code`.
- There is no provider message id, so email rows record `messageId: null`.

**Writing a sandboxed email plugin?** EmDash's sandboxes pass on an error's message but can drop `code` and `retryable`. Without them, one bad address stops the whole broadcast. Put both in the message too, as a marker at the very start:

```
[email-error/1 code=INVALID_REQUEST retryable=false] bad address
```

- `email-error/1` is the format and its version.
- `code` is 1 to 64 letters, digits, `_`, `.` or `-`.
- `retryable` is required: `false` fails this recipient and continues, `true` stops the run.
- Then a space and the text organizers see in the broadcast's history. It can run over several lines. If it's empty, organizers see the whole message, marker included.

Two rules for the marker to work:
- **Put it first, always.** If your message includes a remote server's text, that text goes after your own marker. If you throw a server's text with nothing in front, a marker inside it is read as yours.
- **Name a custom error class with letters only, ending in `Error`** (like `ComailError`). Cloudflare's sandbox can put that name in front of the message.

Apart from such a name, the only text accepted before the marker is what EmDash's sandboxes add (`Plugin <id>:<version> hook email:deliver failed: `, as of EmDash 1.8.0). If EmDash changes that wording, marked errors are treated as plain ones, and stop the run, until this plugin is updated.

If the error still has its own `code`, its fields are used and the marker is only removed from the text. A message without a valid marker is a plain error, as above.

**HTML.** The body is light markdown:
- `#`/`##` headings, `-` and `1.` lists, `**bold**`, `_italic_`;
- `[label](https://…)` links and bare URLs.

It's escaped first and wrapped in a plain layout. The markdown source is also sent as the text part.

## Waitlist

Any atproto account can sign in on a site that signs guests in itself, so a guest without an invite needs a way to ask in.

- **Joining.** `waitlist/join { email }` is for a signed-in guest with neither an invite nor a late pass. An invited guest gets a 409 and no row, whatever the email.
  - The email must match buildtreat's rule (`something@something.tld`, no spaces) and be at most 320 characters after trimming.
  - Joining again updates the email. The entry is keyed by DID, so there's one per guest.
  - The handle stored is the **appview-verified** one, for display. If the appview lookup fails, an earlier handle is kept, never cleared. `me` refreshes it when the verified handle changes.
- **Promoting** adds an `allow` invite **by DID** (through the same code as `invites/add`), so it never depends on the stored handle. If the DID already holds an invite (an allow invite pinned to it, or a late pass), nothing is added. Either way the entry is marked `promoted`; a repeat promote keeps the first `promotedAt`.
  - An allow invite for the guest's handle that hasn't been pinned yet doesn't count: the stored handle may be out of date, and a DID invite admits them for certain. The allowlist then shows both rows until one is removed.
- **Invited another way.** If an organizer adds a waitlister to the allowlist directly, `me` reports `"none"` to them and, on their next visit, marks the entry `promoted`.
- **A join racing a promote** can't put an invited guest back on the list: the join re-checks invites before rewriting a promoted entry, and again after losing a write race, and answers 409 if they're in.
- **Removing** an invite doesn't touch the waitlist. If a promoted guest loses their invite, `me` reports `"none"` and they can join again, which puts the entry back to `waiting`.
- **The site's strip** reads `me.waitlist`: the join form for `"none"`, "you're on the list" for `"member"`.

## Sections and private photos

Spec §6 names two leak risks, and the design is built around them.

**Invited content never becomes EmDash content.** Any signed-in Subscriber has `content:read`, so EmDash's content API would hand invited copy to every visitor who signs in. The plugin therefore stores only **invited** and **hidden** sections, and serves them only through its own tier-checked routes:
- invited: anyone with an invite or a late pass;
- hidden: Editors and Admins only.

Public sections and updates are ordinary EmDash content on the site, and `sections/save` refuses `visibility: "public"`.

**Photos never enter the media library**, which serves files by URL. They live in the private bucket under the photo id and are served only by `photos/file`:
- 404 unless the parent section is visible to the viewer;
- an uncaptioned photo is visible to Editors only.

Uploads are checked server-side:
- the format comes from the file's signature (JPEG, PNG or WebP), never a client header;
- metadata (EXIF/GPS, XMP, IPTC, comments, text chunks, trailing data) is stripped to an allowlist of structural parts before storage;
- the dimensions are read from the stripped bytes;
- animated images (APNG, animated WebP) are refused.

The stripping and sizing are buildtreat's `strip-metadata.ts` and `image-size.ts`, unchanged.

**Showing photos on the site: a site-side proxy.** `photos/file` is a private route. EmDash rejects any browser request to a private route without `X-EmDash-Request: 1`, so a bare `<img src>` pointing at it fails (verified: 403 `CSRF_REJECTED`). EmDash also forces `cache-control: private, no-store` on private responses.

So the site serves photos from **its own endpoint** (buildersretre.at: `/media/site/[id]`) that calls the plugin route on the server, as the signed-in visitor:
- it uses `locals.emdash.handlePluginApiRoute`, which runs in-process and needs no CSRF header;
- the plugin still does the tier check, so the endpoint passes through the plugin's 404s and 503s;
- the endpoint sets its own `cache-control: private, max-age=…`.

Pages then use a plain `<img src="/media/site/{id}">`, with lazy loading and browser caching. The plugin needs no public photo route and no signed URLs.

**Updates** are sections with `kind: "update"` and a `publishedAt` date (`YYYY-MM-DD`). They're listed newest first and kept out of the page order. They don't take photos. Saving an existing entry without `kind` keeps its kind and date.

## Who's coming

Admins curate it:
- `featured/set` shows or hides a confirmed registrant's card and edits its blurb (at most 140 characters);
- `featured/move` orders the shown cards.

The public `attendees` route lists cards that are shown **and** whose registration is still confirmed. A guest who declines later disappears without the curation changing.

Each card carries only two things:
- the person's **appview** profile (handle, display name, https avatar), fetched with `app.bsky.actor.getProfiles`;
- the blurb.

It never includes anything from the registration. Anyone without an appview-verified handle gets no card.

`attendees` is the plugin's only public route. Who's coming is public at every tier, and EmDash gives public routes no `ctx.user` (verified), so a public route can't tier-check anyway. Only the appview profiles are cached, in plugin KV for 5 minutes. A person the appview can't verify is remembered for 1 minute, so anonymous traffic can't make every request call the appview. Who is shown and still confirmed is read from storage on every request, so a decline or a curation change shows at once. The response carries `cache-control: public, max-age=60`, so a browser or edge cache may keep the previous list for up to a minute. The list is capped at 200 cards.

## Importing from buildtreat

`import` takes `{ formId, allowlist, latePasses, registrations, sections?, photos?, featured?, waitlist? }`, built from rows of buildtreat's D1 tables:
- `allowlist` and `latePasses` from the `allowlist` and `late_passes` tables (handle, did, granted_at);
- `registrations` from `registrations` (migrations 0006 + 0008);
- `sections` from `site_sections` (migrations 0010 + 0011): `{ id, title, body, visibility, position, updated_at, updated_by, kind?, published_at? }`;
- `photos` from `site_photos`: `{ id, section_id, alt, width, height, content_type, position, created_at }`;
- `featured` from `site_featured`: `{ did, blurb, shown: 0 | 1, position, updated_at }`;
- `waitlist` from `waitlist` (migration 0003): `{ did, handle, email, created_at, promoted_at }`.

Registration columns map 1:1 to answer names, so the target form should use these names:

`name`, `email`, `phone`, `emergency_name`, `emergency_phone`, `dietary` (JSON array → list), `dietary_other`, `accessibility`, `notes`, `travel_arrival`, `travel_departure`, `travel_mode`, `travel_details`, `support_need`, `support_amount`, `support_contingent` (0/1 → `no`/`yes`)

Other mapping rules:
- `waiver_version` and `coc_version` become the `waiver` and `coc` agreements.
- An unknown status is imported as `declined`.
- **Public sections are skipped** (with a note), and so are their photos. They become EmDash content on the site.
- Invited and hidden sections get the id `bt-<id>`. Photos keep their id, which is also their R2 object key.
- Sections and photos deleted in the editor stay deleted: their ids are remembered (plugin KV, one `import:deleted:<id>` key each, written before the delete), and a re-run of the import skips them with a note.
- Photo alt text is trimmed and capped at 300 characters, with a note when it's cut.
- A waitlist row with `promoted_at` set is imported as `promoted`, otherwise `waiting`. The allowlist row a promotion added comes in with `allowlist`. Rows with an invalid DID or email are skipped with a note.

**Photo bytes** don't travel through the import. Either:
- bind the new site's `photosBinding` to the **same** R2 bucket buildtreat's `SITE_MEDIA` uses, so nothing moves; or
- copy the objects for the imported photo ids from the old bucket to the new one, keeping the keys. Use `rclone copy` with an R2 remote, or `wrangler r2 object get` / `put` per key.
- Import only inserts. A row that already exists is kept as it is, so running the import again can't roll back a registration a guest has edited since, or unpin a handle invite that matched on sign-in. The counts are rows written; `kept` is how many already existed.

## Development

```sh
pnpm install
pnpm test       # vitest, against an in-memory StorageCollection that mirrors EmDash's documented semantics
pnpm typecheck
pnpm build      # tsc -p tsconfig.build.json → dist/ (JS, .d.ts, source maps)
pnpm smoke      # pack the tarball, install it in a scratch node_modules, load both entries by name in plain Node
```

npm gets the compiled `dist/`, not the `.ts` sources: Node won't strip types under `node_modules`, and the `./x.js` import specifiers only exist after the build. Both entries are compiled, the admin one with `jsx: "react-jsx"`, so a site needs no JSX or TypeScript setup for this package.

Route handlers are plain functions over `RouteContext`:
- `createVisitorHandlers({ now })`, `createAdminHandlers({ now })` and `createBroadcastHandlers({ now, dmPds })` take a clock so tests can control it;
- `createSiteHandlers({ now, photosBinding, bucket })` also takes the photo bucket, so tests use a Map-backed one.

Admin pages live in `src/admin/` (`adminEntry` is `emdash-plugin-gathering/admin`). Their tests in `tests/admin/` run under jsdom with `@testing-library/react`. Like plugin-forms' tests, they use a DOM stand-in for kumo (`tests/admin/setup.tsx`) and a stubbed EmDash API (`tests/admin/harness.ts`).

### The sandboxed build

`sandbox/` is a second build of this plugin for EmDash's plugin registry, where sites install it in a sandbox. It isn't published yet. It has the guest routes (`me`, `register`, `decline`, `waitlist/join`, `sections`, `photos/file` and `attendees`) and every admin page: invites, registrations, the form, broadcasts, invite-only content with photos, and who's coming. It never goes into the npm package, and changes nothing for sites using that.

```sh
cd sandbox
pnpm build && pnpm check-size   # sandbox/dist, against the registry's size limits
pnpm test                       # runs the built plugin in EmDash's own sandbox runner
pnpm typecheck
```

It runs the same handlers from `src/routes/`, with a few differences for the site calling it:
- **Answers are wrapped.** EmDash's own envelope is the same, but `data` holds `{ ok: true, data }`, or `{ ok: false, error: { code, status, message, details? } }` for a refusal. Check `ok`: a refusal arrives as HTTP 200, because sandboxed routes can't set a status. EmDash's own checks, like a missing sign-in, still answer 401.
- **`photos/file` isn't wrapped.** It answers with the image, or with a 404 and a short text.
- **`siteGuests` is a plugin setting** ("Accept guests signed in by the site"), off by default, instead of an option in `astro.config.mjs`.

Its admin pages do what the npm plugin's do, except where EmDash's sandboxed pages can't:
- **Invites** are added at most 200 at a time.
- **CSV** is shown as text to copy into a file, in parts when it's long, because these pages can't download files.
- **The deadline** is typed as a date, a time and a UTC offset, because these pages don't know the organizer's time zone.
- **Questions** are edited one at a time, and each save is live at once if the form is active.
- **Broadcasts** go out in batches from the site's scheduler, usually once a minute: about 8 emails or 4 DMs each time, so 100 emails take about 13 minutes. The page shows progress when you press Refresh.
- **A broadcast reaches at most 800 people**, on a site with at most 800 invites, registrations and waitlist entries together.
- **An interrupted send isn't repeated.** If a batch dies while messaging someone, that person is marked "May have arrived", and only you can send to them again. If an email provider reports an error for a message it did deliver, though, Retry sends it again: the plugin can't tell.
- **Without an email provider**, the page can't warn you before you press Send: the broadcast stops at the first email and says why. Send yourself a test first.
- **The DM account** must be hosted on bsky.social. Its handle and app password are in the plugin's settings, and the plugin signs in about once an hour while sending.

- **It holds up to** 200 sections, 200 updates, 500 photos and 200 who's-coming cards.

**Photos are imported from the Media Library**, because sandboxed plugins have no bucket and their pages can't upload files. You upload the photo there, then pick it on the plugin's content page. The plugin copies it into its own storage without its metadata, checks the copy, deletes the original from the library, and only then shows the photo to guests. Know this before you use it:
- **The original is public until the import finishes.** Anyone with its link can open it without signing in. A copy that someone downloaded or a cache kept in that time isn't affected by the delete.
- **An import that's cut off says so.** The content page names the file until the import is done. The plugin keeps trying on its own, and you can press "Try again", or stop the import while the original hasn't been touched.
- **The plugin can't check that the stored file is gone.** It checks that the library no longer lists the photo, but if EmDash fails to remove the file behind it, EmDash only writes that to its log (as of 1.8.0), and the public link keeps working. To be sure, use "Copy URL" in the Media Library before importing, and open that link afterwards.
- **The plugin can't tell whether a page uses the image.** If one does, the image disappears from that page.
- **Phone photos keep the right way up.** That one note is kept from a JPEG's metadata. A PNG or WebP stored on its side is refused, and stays in the library.
- **Photos can be up to 8 MB**, JPEG, PNG or WebP. They're stored in the site's database, where they take about a third more space than the file.
- **It asks for access to the whole Media Library** (read and delete), because EmDash has no smaller permission. It only touches the images you import.

## Releasing

1. Bump `version` in `package.json` and `VERSION` in `src/index.ts` (a test fails if they differ), and move the `CHANGELOG.md` entries under the new version.
2. Merge to `main`, then tag the merge commit: `git tag v0.5.1 && git push origin v0.5.1`.
3. `.github/workflows/release.yml` checks that the tagged commit is on `main` and that the tag matches `package.json`, runs the type check, the tests and the smoke test, and packs the tarball. A second job, the only one that can mint the npm publishing token, publishes that exact tarball with provenance, without installing any dependencies. A prerelease version (`0.6.0-rc.1`) goes out under the `next` dist-tag instead of `latest`.

Publishing uses npm trusted publishing, so no npm token is stored in GitHub. One-time setup:
- publish the first version by hand (`npm login`, then `npm publish` from `main`; `prepack` builds `dist/`), because trusted publishing is configured on an existing package. Don't push a tag for that hand-published version: the workflow would fail trying to publish it again;
- give the `work--right` npm org's developers team write access, so the package isn't tied to one account: `npm access grant read-write work--right:developers emdash-plugin-gathering`;
- on npmjs.com, open the package's **Settings → Trusted publishing**, and add GitHub Actions with repository `Work-Right/emdash-plugin-gathering` and workflow `release.yml`.

## License

MIT. The field model and the admin form editor (`src/admin/form-builder.tsx`, `src/admin/field-row.tsx`) are adapted from `@emdash-cms/plugin-forms` (MIT, © the EmDash contributors).
