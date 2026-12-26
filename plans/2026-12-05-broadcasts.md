# Broadcasts (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Organizers message guests by email (through EmDash's `ctx.email`) or Bluesky DM, to computed audiences plus hand-added people. Every send is snapshotted into a resumable per-recipient ledger. A separate `emdash-plugin-comail` package provides the comail.at email transport.

**Architecture:** Same shape as Phase 1. Pure modules over `StorageCollection`:
- `src/messaging/*`: transports and HTML;
- `src/broadcasts/*`: audiences, ledger, send loop.

They're exposed through organizer-only route handlers built by a factory with an injectable clock and tested against `tests/fake-storage.ts`.
- **Email** goes through `ctx.email.send()` (`email:send` capability), so the plugin never knows the transport.
- **DMs** sign in to a dedicated sender account via its PDS, using the handle and app password from plugin settings, and call `chat.bsky.convo.*` with the `atproto-proxy: did:web:api.bsky.chat#bsky_chat` header.

**Tech stack:** TypeScript, `emdash` 1.7.0 (`definePlugin`, `PluginRouteError`, `admin.settingsSchema`), `astro/zod`, vitest.

**Source being ported (buildtreat, read-only):**
- `src/lib/server/messaging/{email,bsky-dm,audiences,broadcasts,email-template}.ts`
- `src/lib/organizer/dm-text.ts`
- `src/lib/server/organizer/broadcast-actions.ts`

## Global Constraints

- Organizer routes declare no `permission`, so they get EmDash's default `plugins:manage` (Admin). No route is `public`. `tests/plugin.test.ts` pins this.
- Plugin storage queries only filter and order on declared indexes, and return at most 100 rows per page. Use `queryAll`.
- Every organizer-written string that lands in HTML goes through `escapeHtml`. Plain `text` is always sent alongside `html`.
- No regexes written by organizers ever run (ReDoS rule from Phase 1).
- The DID is the identity. Never accept a DID that claims to be the *caller*. Organizers may name recipients by DID or handle; that's addressing, not identity.
- Conventional commits, explicit `git add` paths.

## Decisions (made here, documented in README)

1. **Which form field is the email.** `FormSettings.emailField` (optional) names a field of type `email`. If it isn't set, the first `email`-type field in the form is used. The schema rejects an `emailField` that names a missing or non-`email` field. This keeps working for forms saved before the setting existed.
2. **Audiences** (fixed set): `invited` (every allow invite and late pass), `confirmed`, `declined`, `no_response` (invited, with no registration on the active form). Extras are added by hand. An extra is either a known person's key, an email address (email channel), or a handle or DID (DM channel).
3. **People** merge invites with the active form's registrations. Matching is by DID, then by handle for invites that aren't pinned yet. Key: `did`, else `handle:<handle>`, else `email:<addr>` for ad-hoc extras. An unpinned handle is resolved to a DID at send time through the sender's PDS (`com.atproto.identity.resolveHandle`). If it doesn't resolve, that recipient is marked `failed` with code `UNRESOLVED_HANDLE`. Audiences stay pure, with no network calls.
4. **Email failures from `ctx.email.send()`.** It returns `void` and throws on failure, so there's no message id (`messageId: null`). By default a thrown error is *retryable*, so the run stops and Retry resumes. A provider can mark a per-recipient refusal by throwing an error whose `retryable === false`. comail does this for `REJECTED` and other 4xx refusals. If `ctx.email` is missing (no `email:send` or no provider), the result is `NOT_CONFIGURED` and the route refuses before snapshotting.
5. **DM settings.**
   - `dmHandle` is a `string` field. It isn't secret, and the admin needs to see which account is set.
   - `dmAppPassword` is a `secret` field, encrypted by EmDash (`EMDASH_ENCRYPTION_KEY`).
   - The PDS origin is a plugin **option**, `gatheringPlugin({ dmPds })`, defaulting to `https://bsky.social`, because its host must be in the static `allowedHosts`.
6. **Concurrent runs.** A broadcast carries `runStartedAt`. Send and Retry claim it with `compareAndSet`, and a second run within `RUN_LEASE_MS` (10 min) is a 409. This stops double-click double-sends. buildtreat had no guard.
7. **Email HTML.** The plugin ships a neutral layout: light markdown (headings, lists, bold/italic, links), escaped. Site branding (buildtreat's Dusk Feed shell) is out of scope. Options are serialized JSON, so there's no way to hand in a template function.

## File Structure

| File | Responsibility |
|---|---|
| `src/messaging/result.ts` | `SendResult` type shared by both channels |
| `src/messaging/email-html.ts` | `escapeHtml`, `broadcastHtml(subject, body)`: neutral light-markdown layout |
| `src/messaging/email.ts` | `emailOf(form, registration)`, `findEmailField(form)`, `isEmail`, `sendEmail(email, msg)` → `SendResult` (wraps `ctx.email`) |
| `src/messaging/bsky-dm.ts` | `createDmSession`, `resolveHandle`, `sendDm`, `linkFacets`, `graphemeCount`, `DM_MAX_GRAPHEMES`, over an injected `HttpLike` |
| `src/broadcasts/audiences.ts` | pure: `buildPeople`, `audienceMembers`, `resolveExtras`, `recipientsFor`, `audienceCounts` |
| `src/broadcasts/ledger.ts` | storage: `createBroadcast`, `listBroadcasts`, `getBroadcast`, `unsentRecipients`, `markRecipient`, `claimRun`, `releaseRun`; pure `runBroadcast` |
| `src/settings.ts` | `SETTINGS_SCHEMA`, `DEFAULT_DM_PDS`, `readDmConfig(settings, pds)` |
| `src/routes/broadcasts.ts` | `createBroadcastHandlers({ now })`, `broadcastInputs` |
| `src/storage.ts` | + `broadcasts`, `broadcastRecipients` collections and types |
| `src/forms/types.ts`, `src/forms/schema.ts` | + `settings.emailField` |
| `src/index.ts` | capabilities `email:send`, PDS host in `allowedHosts`, `admin.settingsSchema`, new routes, `dmPds` option |
| `tests/fixtures.ts` | + broadcast collections, `ctx.email`, `ctx.settings`, scriptable `http` |

## Task 1: Form email field

**Files:** modify `src/forms/types.ts`, `src/forms/schema.ts`; create `src/messaging/email.ts` (only `findEmailField`/`emailOf`/`isEmail` in this task); tests `tests/forms-schema.test.ts`, `tests/messaging-email.test.ts`.

**Produces:** `FormSettings.emailField?: string | null`; `findEmailField(form: FormDefinition): string | null`; `emailOf(form: FormDefinition, reg: Registration): string | null`; `isEmail(s: string): boolean`.

- [ ] Failing tests:
  - the schema accepts `emailField` naming an `email` field;
  - it rejects `emailField` naming a `text` field (message mentions "email field") or a missing field;
  - omitted `emailField` still parses;
  - `findEmailField` returns `emailField` when set, else the first `email`-type field, else null;
  - `emailOf` returns the trimmed answer when it's a valid address, null for blank/non-string/invalid.
- [ ] Implement:
  - zod: `emailField: z.string().regex(NAME_RE).nullable().optional()`, plus a `superRefine` check against the flattened fields;
  - `isEmail` is `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` (fixed, linear);
- [ ] `pnpm vitest run tests/forms-schema.test.ts tests/messaging-email.test.ts`, commit `feat: let a form name its email field`.

## Task 2: Transports

**Files:** create `src/messaging/result.ts`, `src/messaging/email-html.ts`, `src/messaging/bsky-dm.ts`; extend `src/messaging/email.ts`; tests `tests/messaging-email.test.ts`, `tests/messaging-email-html.test.ts`, `tests/bsky-dm.test.ts`.

**Produces:**
```ts
type SendResult = { ok: true; messageId: string | null } | { ok: false; code: string; retryable: boolean; detail?: string };
sendEmail(email: EmailAccess | undefined, msg: EmailMessage): Promise<SendResult>
broadcastHtml(subject: string, body: string): string
escapeHtml(s: string): string
interface DmSession { pds: string; did: string; accessJwt: string }
createDmSession(http: HttpLike | undefined, cfg: { handle: string; appPassword: string; pds: string }): Promise<{ ok: true; session: DmSession } | { ok: false; code: string; detail?: string }>
resolveHandle(http: HttpLike, session: DmSession, handle: string): Promise<string | null>
sendDm(http: HttpLike, session: DmSession, did: string, text: string): Promise<SendResult>
linkFacets(text: string): LinkFacet[]
graphemeCount(text: string): number; DM_MAX_GRAPHEMES = 1000
```
- [ ] Failing tests:
  - `sendEmail`:
    - `undefined` → `NOT_CONFIGURED` (not retryable);
    - success → `{ ok: true, messageId: null }`;
    - a throw → retryable `SEND_FAILED` with the message as detail;
    - a throw of `{ retryable: false, code: "REJECTED" }` → non-retryable `REJECTED`.
  - `broadcastHtml` (port of buildtreat's cases):
    - escapes `<script>`;
    - renders `# h`, `- list`, `1. list`, `**b**`, `_i_`, `[label](https://x)`, bare URLs, with trailing punctuation trimmed;
    - ignores `javascript:` links.
  - DM (port of buildtreat's `bsky-dm.test.ts`, with `fetchFn` → `HttpLike`):
    - createSession success / 401 / non-JSON;
    - chat calls carry `atproto-proxy`;
    - 400 → non-retryable with the XRPC error name;
    - 401 and 5xx → retryable;
    - facets byte offsets, including emoji; email local part not linked.
- [ ] Implement by porting. Every network call goes through `http.fetch(url, init)` with `AbortSignal.timeout(10_000)`.
- [ ] Run tests; commit `feat: email and Bluesky DM transports`.

## Task 3: Audiences

**Files:** create `src/broadcasts/audiences.ts`; test `tests/audiences.test.ts`.

**Consumes:** `Invite`, `Registration` (storage), `emailOf` (Task 1), `isDid`, `normalizeHandle`.

**Produces:**
```ts
const CHANNELS = ["email", "dm"] as const; type Channel
const AUDIENCES = ["invited", "confirmed", "declined", "no_response"] as const; type Audience
interface Person { key: string; did: string | null; handle: string | null; email: string | null; invited: boolean; status: RegistrationStatus | null }
interface Recipient { key: string; did: string | null; handle: string | null; email: string | null }
buildPeople(invites: Invite[], registrations: Registration[], form: FormDefinition | null): Person[]
audienceMembers(audience: Audience, people: Person[]): Person[]
resolveExtras(entries: string[], people: Person[], channel: Channel): { ok: true; recipients: Recipient[] } | { ok: false; bad: string[] }
recipientsFor(audience: Audience | null, people: Person[], extras: Recipient[], channel: Channel): Recipient[]
audienceCounts(people: Person[]): Array<{ id: Audience; label: string; counts: Record<Channel, number> }>
```
- [ ] Failing tests:
  - a DID invite plus its registration becomes one person;
  - a handle invite matches a registration with that handle;
  - a registrant with no invite is still a person (`invited: false`), counted in confirmed/declined but not in `invited`/`no_response`;
  - `no_response` excludes anyone with a registration of either status;
  - an allow invite and a late pass for the same person don't double-count;
  - email recipients drop people without an address and dedupe case-insensitively on it;
  - DM recipients keep everyone with a DID or handle;
  - extras: a known key is accepted; an ad-hoc email only works on email; an ad-hoc handle/DID only works on DM; garbage is returned in `bad`;
  - extras merge after the audience (the audience row wins and blank emails get filled);
  - `audience: null` means extras only.
- [ ] Implement; run; commit `feat: broadcast audiences over invites and registrations`.

## Task 4: Ledger and run loop

**Files:** modify `src/storage.ts`; create `src/broadcasts/ledger.ts`; update `tests/fixtures.ts`; test `tests/ledger.test.ts`.

**Produces:**
```ts
STORAGE.broadcasts = { indexes: ["createdAt", "channel"] }
STORAGE.broadcastRecipients = { indexes: ["broadcastId", "status", "order"] }
interface Broadcast { channel: Channel; subject: string; body: string; audience: Audience | null; extras: string[]; sentBy: string; createdAt: string; recipientCount: number; runStartedAt: string | null }
interface BroadcastRecipient extends Recipient { broadcastId: string; order: number; status: "pending" | "sent" | "failed"; errorCode: string | null; detail: string | null; messageId: string | null; updatedAt: string }
RUN_LEASE_MS = 600_000
createBroadcast(c, input: Omit<Broadcast, "createdAt"|"recipientCount"|"runStartedAt"> & { recipients: Recipient[] }, now: string): Promise<string>  // claims the run
claimRun(c.broadcasts, id, now: Date): Promise<boolean>; releaseRun(c.broadcasts, id): Promise<void>
unsentRecipients(c.broadcastRecipients, id): Promise<BroadcastRecipient[]>  // pending + failed, by order
markRecipient(c.broadcastRecipients, row, result: SendResult, now: string): Promise<void>
getBroadcast(c.broadcasts, id); listBroadcasts(c): Promise<BroadcastView[]>  // newest first, with recipients + counts
runBroadcast(worklist, send, mark): Promise<{ sent: number; failed: number; stopped: string | null }>
```
- [ ] Failing tests:
  - create snapshots N pending rows in order;
  - a retryable failure keeps `pending` and records the code; a hard failure → `failed`; success → `sent` and clears the code;
  - `unsentRecipients` returns pending + failed in order, across more than 100 rows;
  - `runBroadcast` stops at the first retryable failure, counts sent/failed, and resumes from the stop point on the next call;
  - `claimRun`: false while another run is within the lease, true after it expires or is released;
  - `listBroadcasts` is newest first with per-status counts.
- [ ] Implement; run; commit `feat: broadcast ledger with resumable runs`.

## Task 5: Settings and routes

**Files:** create `src/settings.ts`, `src/routes/broadcasts.ts`; test `tests/routes-broadcasts.test.ts`.

**Produces:** routes, all Admin:

| Route | Input | Output |
|---|---|---|
| `broadcasts/audiences` | `{}` | `{ people, audiences, channels: { email: boolean, dm: boolean } }` |
| `broadcasts/list` | `{}` | `{ broadcasts }` |
| `broadcasts/test` | `{ channel, to, subject?, body }` | `{ message }` |
| `broadcasts/send` | `{ channel, audience \| null, extras: string[], subject?, body }` | `{ id, run, message }` |
| `broadcasts/retry` | `{ id }` | `{ id, run, message }` |

Behavior ported from `broadcast-actions.ts`:
- **Validation:**
  - email needs a subject and body;
  - a DM needs a body of at most `DM_MAX_GRAPHEMES` graphemes and ignores the subject;
  - unknown extras → 400 listing them;
  - no recipients → 400.
- **Configuration:** `503` when the channel isn't configured (email: `ctx.email` missing; DM: settings missing).
- **DM ordering:** a DM signs in *before* snapshotting. A sign-in failure → 502, and no broadcast is created.
- **Retry:**
  - unknown id → 404;
  - nothing left → 400;
  - another run within the lease → 409.

  The lease is released in `finally`.
- **Run message:** "Sent N.", plus "N failed." and "Stopped at CODE — retry to resume." when they apply.

- [ ] Failing tests for each row above, using fixtures with `email.send` spy/throw and scripted `http` for PDS calls.
- [ ] Implement; run; commit `feat: broadcast routes (audiences, test, send, retry, history)`.

## Task 6: Wiring and docs

**Files:** modify `src/index.ts`, `tests/plugin.test.ts`, `README.md`, `CLAUDE.md`.

- [ ] Failing test (`plugin.test.ts`):
  - descriptor capabilities `["network:request", "email:send"]`;
  - `allowedHosts` `["public.api.bsky.app", "bsky.social"]` by default; `gatheringPlugin({ dmPds: "https://pds.example" })` → `pds.example`;
  - descriptor `settingsSchema` has `dmHandle` (string) and `dmAppPassword` (secret);
  - the five broadcast routes are registered with no permission.
- [ ] Implement:
  - `gatheringPlugin(options)` and `createPlugin(options)` share one `pluginConfig(options)` helper;
  - an invalid `dmPds` URL throws at config time.
- [ ] README: broadcasts section (routes, audiences, email field rule, DM setup with app password "Allow access to your direct messages", error semantics for email providers); status table.
- [ ] Commit `feat: wire broadcasts into the plugin`, then `docs: broadcasts`.

## Task 7: comail transport plugin (separate repo)

`new-project emdash-plugin-comail --remote --org Work-Right` → `/Users/bryan.guffey/Code/emdash-plugin-comail`.

- `comailEmail({ from, categories? })` descriptor:
  - capabilities `["hooks.email-transport:register", "network:request"]`;
  - `allowedHosts: ["smtp.atmos.email"]`;
  - `settingsSchema`: `apiKey` (secret), `did` (string).
- `createPlugin(options)` registers `"email:deliver": { exclusive: true, handler }`.
- The handler POSTs to `https://smtp.atmos.email/v1/send` with `Authorization: Bearer <apiKey>` and `X-Atmos-DID: <did>`. The body is `{ from, to, subject, text, html?, replyTo?, category? }`, where the category comes from `options.categories[event.source]`. On failure it throws `ComailError { code, retryable, detail }`, using the same classification as buildtreat's `email.ts`: retryable for `RATE_LIMITED`, `QUEUE_FULL`, `TEMPORARILY_UNAVAILABLE`, `INTERNAL_ERROR`, 429, 5xx, network and timeout errors; otherwise `retryable: false`. `cc` is rejected (comail sends one recipient per call).
- Tests port buildtreat's `email.test.ts`. Commit, push a branch, open a PR.

## Verification

- `pnpm install --frozen-lockfile && pnpm typecheck && pnpm test` in both repos.
- Scratch EmDash site in `/tmp`: install both plugins with `file:`, set settings, call `broadcasts/audiences` and `broadcasts/send` (email via EmDash's dev console provider), and check the history. Stop the dev server with `pnpm exec astro dev stop`.
