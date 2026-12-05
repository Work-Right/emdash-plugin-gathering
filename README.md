# emdash-plugin-gathering

Invite-only gatherings for [EmDash CMS](https://github.com/emdash-cms/emdash). Guests sign in with their atproto account. Organizers keep an invite list, build the registration form, and export the registrations.

It's a **native** EmDash plugin (in-process). Sandboxed plugins can't see who the visitor is on routes visitors call, and this plugin needs to.

Status: **0.1, Phase 1.**

| Area | Status |
|---|---|
| Invites, late passes, registration form engine, registrations, CSV export, buildtreat import | Done |
| Broadcasts (email and Bluesky DM) | Not yet |
| Tier-gated sections and photos | Not yet |
| React admin pages | Not yet |

## Install

```js
// astro.config.mjs
import { gatheringPlugin } from "@work-right/emdash-plugin-gathering";
import { atproto } from "@emdash-cms/auth-atproto";

export default defineConfig({
	integrations: [
		emdash({
			authProviders: [atproto({ allowedDIDs: ["did:plc:…", "did:plc:…"] })],
			plugins: [gatheringPlugin()],
		}),
	],
});
```

Capabilities: `network:request`, for `public.api.bsky.app` only. The plugin uses it to look up the handle the appview has verified for a DID.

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

Route handlers are plain functions over `RouteContext`. `createVisitorHandlers({ now })` and `createAdminHandlers({ now })` take a clock so tests can control it.

## License

MIT. The field model is adapted from `@emdash-cms/plugin-forms` (MIT, © the EmDash contributors).
