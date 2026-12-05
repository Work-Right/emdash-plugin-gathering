# emdash-plugin-gathering

Invite-only gatherings for [EmDash CMS](https://github.com/emdash-cms/emdash). Guests sign in with their atproto account. Organizers keep an invite list, build the registration form, export the registrations, and message guests by email or Bluesky DM.

It's a **native** EmDash plugin (in-process). Sandboxed plugins can't see who the visitor is on routes visitors call, and this plugin needs to.

Status: **0.2, Phase 2.**

| Area | Status |
|---|---|
| Invites, late passes, registration form engine, registrations, CSV export, buildtreat import | Done |
| Broadcasts (email and Bluesky DM) | Done |
| Tier-gated sections and photos | Not yet |
| React admin pages | Not yet |

## Install

```js
// astro.config.mjs
import { gatheringPlugin } from "@work-right/emdash-plugin-gathering";
import { atproto } from "@emdash-cms/auth-atproto";
import { comailEmail } from "@work-right/emdash-plugin-comail";

export default defineConfig({
	integrations: [
		emdash({
			authProviders: [atproto({ allowedDIDs: ["did:plc:…", "did:plc:…"] })],
			plugins: [
				gatheringPlugin(), // or gatheringPlugin({ dmPds: "https://your.pds.example" })
				comailEmail({ from: "events@example.com" }), // any EmDash email provider works
			],
		}),
	],
});
```

Capabilities:
- `network:request`, for two hosts:
  - `public.api.bsky.app`, to look up the handle the appview has verified for a DID;
  - the DM sender's PDS (`dmPds`, default `https://bsky.social`), for Bluesky DMs.
- `email:send`, for email broadcasts through `ctx.email`. The plugin doesn't care which transport sends the mail; it uses whichever email provider the site has active. [`@work-right/emdash-plugin-comail`](https://github.com/Work-Right/emdash-plugin-comail) is one option.

Settings (Admin → Plugins → gathering):
- `dmHandle`: the handle broadcast DMs are sent from.
- `dmAppPassword`: a secret, encrypted with `EMDASH_ENCRYPTION_KEY`. Create it on that account with **"Allow access to your direct messages"** checked.

## Identity model

- **Guests sign in with Atmosphere Login** (`@emdash-cms/auth-atproto`) and become Subscribers. Every decision is keyed by **DID**.
- **The plugin reads the DID from the user's email.** EmDash doesn't expose a user's linked atproto DID to plugins yet. Atmosphere Login stores atproto users with the synthetic email `did-<method>-<id>@atproto.invalid`, so `didFromUser()` recovers the DID from that.
  - `did:plc` always works.
  - A `did:web` whose id contains `-` can't be recovered unambiguously, so it's refused.
- **Never add `atproto.invalid` to EmDash's self-signup allowed domains.** Only Admins can change a user's email, so the synthetic address is trustworthy as long as that rule holds.
- **Invites can be a DID or a handle.**
  - A handle invite matches only the **appview-verified** handle, never the handle a PDS claims.
  - On first use, the handle invite is **pinned** to the guest's DID.
  - A handle pinned to one DID never matches another.
- **Late passes** let one person register past the form's deadline, whether or not they're on the allowlist.
- **Roles:**
  - Editors and Admins get the organizer tier.
  - Registrant data and the organizer routes need `plugins:manage` (Admin).

## Routes

All routes live under `/_emdash/api/plugins/gathering/`. POSTs need the `X-EmDash-Request` header.

| Route | Who | Input | Returns |
|---|---|---|---|
| `me` | signed-in (`content:read`) | — | `{ did, handle, tier, invited, latePass, gate, form, registration }`. `form` and `registration` are only sent to organizers and to guests with an invite or a late pass (a late pass alone counts). |
| `register` | signed-in + invited | `{ answers }` | `{ registration }`. Errors: 400 `{ errors }`, 403 when not invited or the deadline has passed, 404 when no form is active. |
| `decline` | signed-in + invited | `{}` | `{ registration }`. Declining stays open after the deadline. |
| `invites/list` | Admin | `{ kind: "allow" \| "latePass" }` | `{ invites }` |
| `invites/add` | Admin | `{ kind, entries: string[] }` | `{ added, skipped }` |
| `invites/remove` | Admin | `{ id }` | `{ removed }` |
| `forms/list` | Admin | — | `{ forms, activeFormId }` |
| `forms/get` | Admin | `{ id }` | `{ id, form, revision }` |
| `forms/save` | Admin | `{ id \| null, definition, revision \| null }` | `{ id, revision }`. An update must pass the `revision` it read from `forms/get` (400 without one). Returns 409 when the revision is stale or the slug is taken. |
| `forms/activate` | Admin | `{ id }` | Makes this the single active form and closes the previous one. |
| `registrations/list` | Admin | `{ formId? }` | `{ formId, form, registrations, counts }` |
| `registrations/edit` | Admin | `{ did, answers }` | Organizer correction. A patch: answers left out keep their stored values, and `""` or `null` clears one. Never changes status or agreements. On a declined registration, required fields may stay empty (only answers given are checked). |
| `registrations/export` | Admin | `{ formId? }` | CSV (a raw response), with a formula-injection guard |
| `import` | Admin | buildtreat export (see below) | `{ invites, latePasses, registrations, kept, notes }` |
| `broadcasts/audiences` | Admin | — | `{ people, audiences, channels: { email, dm } }`. `audiences` gives per-channel recipient counts. `channels` says which channels can send right now. |
| `broadcasts/send` | Admin | `{ channel: "email" \| "dm", audience \| null, extras: string[], subject?, body, requestId? }` | `{ id, run: { sent, failed, stopped }, message }`. `requestId` is an idempotency key: make one per compose. It becomes the broadcast id, so a double click or resubmit returns 409 instead of sending twice. Errors: 400 (validation, unusable extras in `details.bad`, nobody to send to), 409, 503 when the channel isn't configured, 502 when DM sign-in fails. |
| `broadcasts/retry` | Admin | `{ id }` | Same as `send`. Errors: 404, 400 when nothing is left to send, 409 while another run holds the broadcast. |
| `broadcasts/test` | Admin | `{ channel, to, subject?, body }` | `{ message }`. Sends one message to an address or handle and records nothing. |
| `broadcasts/list` | Admin | — | `{ broadcasts }`: newest first, each with `counts` (`pending`, `sent`, `failed`). |
| `broadcasts/get` | Admin | `{ id }` | `{ broadcast }` with every recipient row (status, error code, detail). |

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

`audience: null` sends to the hand-added people only.

**Hand-added people** (`extras`) can be:
- anyone the plugin knows, by DID, handle or `key` (from `broadcasts/audiences`), on either channel;
- a new email address, on email only (a known person with no address is refused, not silently dropped);
- a new handle or DID, on DM only.

**Channels:**
- **Email** goes to the address in the registration's email field. A form marks that field with `settings.emailField` (the `name` of an `email`-type field). If it's unset, the form's first `email` field is used. People without a usable address are left out, and a shared address gets one copy. Invitees who never registered have no address, so use DMs to nudge them.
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

**HTML.** The body is light markdown:
- `#`/`##` headings, `-` and `1.` lists, `**bold**`, `_italic_`;
- `[label](https://…)` links and bare URLs.

It's escaped first and wrapped in a plain layout. The markdown source is also sent as the text part.

## Importing from buildtreat

`import` takes `{ formId, allowlist, latePasses, registrations }`, built from rows of buildtreat's D1 tables:
- `allowlist` and `latePasses` from the `allowlist` and `late_passes` tables (handle, did, granted_at);
- `registrations` from `registrations` (migrations 0006 + 0008).

Registration columns map 1:1 to answer names, so the target form should use these names:

`name`, `email`, `phone`, `emergency_name`, `emergency_phone`, `dietary` (JSON array → list), `dietary_other`, `accessibility`, `notes`, `travel_arrival`, `travel_departure`, `travel_mode`, `travel_details`, `support_need`, `support_amount`, `support_contingent` (0/1 → `no`/`yes`)

Other mapping rules:
- `waiver_version` and `coc_version` become the `waiver` and `coc` agreements.
- An unknown status is imported as `declined`.
- Import only inserts. A row that already exists is kept as it is, so running the import again can't roll back a registration a guest has edited since, or unpin a handle invite that matched on sign-in. The counts are rows written; `kept` is how many already existed.

## Development

```sh
pnpm install
pnpm test       # vitest, against an in-memory StorageCollection that mirrors EmDash's documented semantics
pnpm typecheck
```

Route handlers are plain functions over `RouteContext`. `createVisitorHandlers({ now })`, `createAdminHandlers({ now })` and `createBroadcastHandlers({ now, dmPds })` take a clock so tests can control it.

## License

MIT. The field model is adapted from `@emdash-cms/plugin-forms` (MIT, © the EmDash contributors).
