# emdash-plugin-gathering

> Created from `Work-Right/project-template` on 2026-12-05

<!--
  This file gives Claude Code context for THIS project AND carries the
  cross-project conventions that used to live in ~/.claude/CLAUDE.md.

  Why the duplication: claude.ai cloud sessions read this file from the
  repo at session start, but they DO NOT read your local ~/.claude/CLAUDE.md.
  So anything the cloud session needs to know — workflow norms, deploy
  target, GitHub org — has to live in the repo. Local Mac mini sessions
  read both this file and ~/.claude/CLAUDE.md; the local file keeps
  machine-specific stuff (Safehouse sandbox, M-series hardware, installed
  toolchain inventory). This file owns the portable parts.

  Sections below are scaffolds — delete the ones that don't apply,
  expand the ones that do.
-->

## Cross-project conventions

These hold across every project Bryan owns. Cloud sessions need them in-repo;
local sessions get them from both here and `~/.claude/CLAUDE.md`.

- **Architect / implementer split.** Bryan describes *what* and *why*. You
  figure out *how* and execute. When you hit an ambiguous decision, make the
  call and document it — don't block.
- **Commits.** Conventional commits. `feat:`, `fix:`, `chore:`, `docs:`,
  `refactor:`, `test:`, `perf:`, `style:`. Commit frequently. Push to a
  branch, not main.
- **PRs.** All work goes through PRs — direct commits and pushes to main
  are blocked.
- **Review before the PR.** When the work on a branch is done, run
  `/code-review <branch>` on that branch and fix what it finds before
  opening the PR. Say in the PR body that it ran and what you changed.
- **AI review is PR-Agent, not CodeRabbit.** CodeRabbit is gone: don't
  wait for it, `@coderabbitai` it, or treat old CodeRabbit comments as
  current. The `AI review` workflows (`.github/workflows/review-*.yml`)
  run PR-Agent on Claude, which posts one review comment per PR and
  updates it on each non-bot push. Draft PRs are skipped: the first
  review runs when the PR is marked ready. Dependabot PRs are skipped
  too (they run without the API key); comment `/review` to review one.
  A PR comment starting with
  `/` (`/review`, `/describe`, `/improve`) re-runs it on demand, but only
  from someone with write access and only on a same-repo branch, not a
  fork. Its findings are input, not orders: check each one before
  changing code.
- **Deploy.** Railway unless stated otherwise. Frontend is SvelteKit unless
  stated otherwise.
- **GitHub org.** `Work-Right`.
- **Issue tracking: Jira project `EPG`** on `makeworkbetter.atlassian.net`, through
  the Atlassian MCP. Jira is the only tracker. Before starting work, find the
  item (JQL) or create one. Put its key in the branch name and the PR title
  (`EPG-123: …`); the `Jira key` CI check fails a PR whose title has
  none (bot PRs are exempt). Move the
  item to *In Progress* when you start; Jira automation moves it after that
  (PR opened → *In Review*, merged to `main` → *Done*; this repo has no
  `staging` branch). It links every key in the branch name, PR title, PR
  body and commit messages, so don't mention other items' keys there.
  Before you stop, add a comment
  starting `Handoff:` saying where things stand and what's next. When
  resuming an item, read its latest `Handoff:` comment first. Cloud sessions
  use Jira the same way.
- **Decisions: deciduous.** Decisions via `deciduous nodes`. The
  database lives in `.deciduous/deciduous.db` (gitignored; the pre-commit
  hook backs it up to R2 — project-template ADR 0002). `scripts/restore-dbs.sh` restores a
  fresh clone from the **last successful** R2 upload — the backup step is
  non-blocking, so a failed or unconfigured upload means recovery is stale
  or unavailable; heed the hook's backup warnings. Every upload also keeps
  a dated copy (`restore-dbs.sh --list`, then `--from STAMP`), and the hook
  refuses to upload a DB with under half the last backup's rows — a 🛑
  there usually means the live DB was destroyed and recreated empty:
  restore, don't commit around it. Only for an intended shrink:
  `BACKUP_ALLOW_SHRINK=1 git commit …`.
- **Git guardrails** are Claude Code permissions (`permissions.deny` in
  `.claude/settings.json`): rebase, reset, cherry-pick, tag, branch
  delete/rename, clean, am, apply, `checkout .`, `restore .`, force-push and
  turning the git hooks off (`--no-verify`, `core.hooksPath`) are refused
  in their common spellings. These are pattern rules, not a sandbox:
  `git -C <dir> …`, wrappers (`env`, `xargs`, `sh -c`) and `GIT_CONFIG_*`
  variables get past them. Treat the rules as the policy, not the limit.
  `git merge` is allowed. Don't work around a refusal; say so instead.
  The rules match anywhere in a command, so a commit message or PR body
  that quotes a denied flag is refused too: describe it, or pass the text
  from a file (`git commit -F`, `gh pr create --body-file`).
- **Historical `#N` references (chainlink) mean `EPG-N`.** Issues before
  the move to Jira were chainlink `#N`; each was imported as `EPG-N` with
  the same number. The repo is public, so the chainlink export isn't
  committed: it's attached to EPG-14 in Jira. This covers chainlink issue
  refs only: a `(#N)` in a PR title or merge commit is a GitHub PR, and
  `#N` in template-managed files is a project-template issue.
- **Test environment for hooks.** The pre-push hook runs the test suite
  without `.env`. Variables the tests need go in `.hookenv` (gitignored,
  `KEY=value` lines), which the hook loads first.
- **Generated-file merges.** The pre-commit hook snapshots the deciduous
  docs exports into every commit, which would make every PR conflict on
  them. `.gitattributes` defuses this with per-clone merge drivers
  (config, not attributes, so `scripts/install-hooks.sh` wires them):
  the deciduous docs exports use `keep-ours` (safe — deciduous's
  git-merged event files are the real source of truth; the export
  regenerates next commit) and `CHANGELOG.md` uses the built-in union
  driver. Both auto-resolve on `git pull`, no manual step. GitHub cannot
  run custom drivers server-side, so a PR that still shows conflicts
  clears with a local `git pull --no-rebase origin main`, then push.
- **Project-specific gitignore.** The shipped `.gitignore` is
  template-managed — `update-project-from-template` overwrites it. Put
  project-only ignore patterns (credentials, build outputs, research
  scratch dirs, ML models, etc.) in `.gitignore.local` instead. The
  shipped `.gitignore` already lists `.gitignore.local` so it never
  gets committed. Git does NOT read `.gitignore.local` automatically,
  so `scripts/install-hooks.sh` (run at scaffold time and on every
  clone) symlinks `.git/info/exclude` → `.gitignore.local` — that's
  git's per-clone extension point, and the symlink means edits
  propagate live. If you add a `.gitignore.local` for the first time
  after scaffolding, re-run `./scripts/install-hooks.sh` to wire it up.
  Migrate any project-specific patterns from `.gitignore` before the
  next template backfill.
- **Tool reach for risky actions.** Pause and confirm before destructive
  git operations, force-pushes, deletions, or actions visible to others
  (PR comments, etc.). The "executing actions with care" pattern applies.

## Cloudflare CLI - cf - v20260928

`cf` is Cloudflare's current CLI and covers the whole Cloudflare platform. Prefer it over Wrangler: create projects with `cf init`, develop with `cf dev`, deploy with `cf deploy`, and manage account resources with `cf <product> …` (for example `cf d1 list`).

Wrangler is only for projects that already use it – a `wrangler.jsonc`, `wrangler.json` or `wrangler.toml` file – or when the user asks for it. Keep using Wrangler in those projects unless asked to migrate, and use `cf migrate` in this case.

`cf` commands differ from Wrangler's; check `cf --help` or `cf cli search <what you want to do>` instead of guessing. If a `cf` command fails in a project that doesn't use Wrangler, don't fall back to Wrangler (including `npx wrangler`) without offering to report it.

A migrated project wins over the Wrangler-file rule: if the project has a
`cloudflare.config.ts` or lists `cf` in its `package.json`, use `cf` even
when a Wrangler config file is still present.

Cloud sessions: the `cloud-setup.sh` SessionStart hook installs a pinned
`cf` only when it is missing or not the pinned version, and reports that
install or why it failed; when the pinned `cf` is already present it stays
silent. Installing is not
authenticating: account commands need `CLOUDFLARE_API_TOKEN` set as an
**environment variable** in the cloud environment (a scoped account API
token), a `CLOUDFLARE_API_TOKEN` line in the project's `.env`, or a
configured `cf` auth profile (`cf auth whoami`). The environment's network
access must also reach `api.cloudflare.com`: if it restricts outbound
hosts, add that one. A claude.ai
network secret does not work for `cf`: `cf` refuses to run without a local
token, and the proxy does not replace an `Authorization` header `cf` has
already set. `cf` caches account details in `.cloudflare/` (gitignored).

## What this project is

`emdash-plugin-gathering` (npm, unscoped; owned by the `work--right` npm
org, since the `@work-right` scope isn't available) is a **native** plugin for
[EmDash CMS](https://github.com/emdash-cms/emdash) for invite-only
gatherings. Guests sign in with their atproto account. Organizers manage an
invite list, build the registration form, and export registrations; message
attendees by email or Bluesky DM; and publish sections and photos that only
invited guests can see. It is being extracted from
[`Work-Right/buildtreat`](https://github.com/Work-Right/buildtreat) (the
buildersretre.at site), which will move onto EmDash on top of it. The design
lives in buildtreat:
- spec: `docs/superpowers/specs/2026-12-04-emdash-plugin-design.md`
- plans: `docs/superpowers/plans/`

## Architecture at a glance

- **Native today, sandboxed build designed.** The published plugin runs
  in-process (`definePlugin` from `emdash`) because of its React admin, its
  private R2 photo bucket and its send-everything broadcast runs. Visitor
  identity is not the reason: sandboxed plugins get `routeCtx.user` on private
  routes. A sandboxed registry build is designed in
  `docs/superpowers/specs/2026-12-22-sandboxed-registry-design.md`; upstream
  gaps are in `docs/upstream-emdash.md`.
- **`sandbox/` is that build**, unpublished: a private workspace package with the
  guest routes and every admin page.
  `src/plugin.ts` lists the routes; `src/route.ts` wraps the
  shared handlers (results as data, snake_case collection names, `siteGuests`
  from settings). Its storage must match `STORAGE`, and a test checks. Keep
  every route at 25 bridge calls or fewer (`tests/limits.test.ts`): Cloudflare
  stops a request at 30, and the local runner doesn't.
- **`sandbox/src/admin/` is one route for every admin page** (`route.ts`, Block
  Kit). `PAGES` gives each page its minimum role, checked before any storage
  call; EmDash only checks `content:edit_any`. Buttons and forms carry the
  page's state, which is untrusted input. Refuse by throwing `GatheringError`,
  and keep a refused form's `block_id` so EmDash keeps what was typed. EmDash
  replaces the page with an error over 2,000 values, 256 KB, or 64 KB in one
  string: `tests/admin.test.ts` runs every answer through its validator.
  Form editing (`src/forms/edit.ts`) is shared with the React builder.
- **`sandbox/src/broadcasts.ts` sends in scheduled batches** (`hooks.cron`).
  Save a row as `UNCONFIRMED` before its send, and never resend such a row
  without an organizer's word: that's what stops a run that died from
  messaging someone twice. Give every scheduled task a new name (EmDash
  deletes a finished one-shot by name). `tests/broadcasts.test.ts` kills a
  run at every call it makes.
- **`sandbox/src/photo-import.ts` moves a photo out of the public library.** A
  KV record (`photo-import:<mediaId>`) is written first and removed last; its
  phase is `copy`, then `delete` (too late to stop), or `stop`. The photo row
  stays `pending`, so hidden, until the original is gone. Never delete the
  original before the copy reads back, and never show the photo before the
  original is gone: `tests/photo-import.test.ts` cuts a run off at every call.
  Stripping drops the EXIF orientation, which native's browser upload bakes in,
  so `orientation.ts` puts that one tag back.
  `photo-store.ts` keeps the bytes as base64 chunks in `photo_chunks`, the one
  collection native doesn't have. `sandbox/src/caps.ts` holds the size caps.
- **`sandbox/dist/plugin.mjs` is 126.6 KB of the registry's 128 KB.** It can't
  be split (the runner loads one module), so share code before adding any. Run
  `pnpm check-size`.
- **Pure modules over `StorageCollection`.** `src/` holds plain TypeScript:
  - `invites` (DID-pinned allowlist and late passes)
  - `waitlist` (uninvited guests asking in; promote adds an allow invite by DID)
  - `forms/*` (definition schema, conditional visibility, validation, versioned store)
  - `registrations`
  - `gate` (deadline)
  - `csv`
  - `import` (from buildtreat's D1)
  - `messaging/*` (transports: `email` over `ctx.email`, `bsky-dm` over `ctx.http`, `email-html`)
  - `broadcasts/*` (`audiences`, pure; `ledger`, the snapshot and the resumable run loop)
  - `site/*` (`tier`, the one visibility rule; `sections`; `photos`, plus `strip-metadata` and `image-size` ported verbatim; `featured`, who's coming; `bucket`, the photo storage interface; `r2-bucket`, the private R2 bucket via `cloudflare:workers`)

  All of it runs against EmDash plugin storage, which only queries indexed
  fields and returns at most 100 rows a page.
- **Shared code runs without `emdash` or zod.** Everything in `src/` except
  `index.ts`, `native.ts`, `site/r2-bucket.ts`, `site/cloudflare-env.ts` and
  `admin/` will also run in the sandboxed build, so at runtime it may import
  only `valibot` and `emdash/plugin` (types from `emdash` are fine).
  `tests/shared-imports.test.ts` enforces it. Throw `GatheringError`
  (`src/errors.ts`), not `PluginRouteError`. Build schemas from the helpers in
  `src/validation.ts`, not valibot's `object` and `record`, which accept
  arrays. `src/native.ts` `nativeRoute()` checks a route's input and converts
  the errors for EmDash; every native route goes through it, and none uses
  EmDash's `input` option (zod only).
- **Routes in `src/routes/`.** `visitor.ts` (`me`, `register`, `decline`, `waitlist/join`)
  declares `permission: "content:read"`, so `ctx.user` is set for signed-in
  Subscribers. `admin.ts` and `broadcasts.ts` routes keep EmDash's default
  `plugins:manage` (Admin). `site.ts` mixes the three: visitor reads use
  `content:read`, site editing uses `content:edit_any` (Editor),
  who's-coming curation uses Admin, and `attendees` is public.
- **Settings and options.** The DM sender's handle and app password are
  plugin settings (`src/settings.ts`; the password is a `secret` field). The
  DM PDS is a plugin option, `dmPds`, because its host must be in the static
  `allowedHosts`. `src/index.ts` wires both into `definePlugin` and exports the
  `gatheringPlugin()` descriptor for `astro.config.mjs`.
- **Admin pages in `src/admin/`** (React, kumo, Phosphor) are wired through
  `adminEntry` plus `ADMIN_PAGES` and `ADMIN_WIDGETS` in `src/admin-config.ts`,
  the same pattern as EmDash's `packages/plugins/forms`. They call routes
  through `src/admin/api.ts`, which wraps `apiFetch` from
  `emdash/plugin-utils` to add the CSRF header.
- **Identity is the DID.** `src/identity.ts` `didFromUser()` is the only
  place the plugin learns who the visitor is. It parses Atmosphere Login's
  synthetic `did-…@atproto.invalid` email, because EmDash doesn't expose
  linked accounts to plugins yet.
- **Tests run against `tests/fake-storage.ts`**, an in-memory
  `StorageCollection` that mirrors EmDash's documented semantics.

## How to work on this

- The plugin has no site of its own. Check behavior end to end by installing
  it into a scratch EmDash site:
  - `pnpm create emdash@latest site --template starter --platform cloudflare`;
  - `pnpm pack` here (`prepack` builds `dist/`), then in the site
    `pnpm add file:/path/to/emdash-plugin-gathering-<version>.tgz`. A
    tarball installs exactly what npm would publish; a directory `file:`
    install skips `prepack` and copies whatever stale `dist/` is lying
    around;
  - sign in as admin with `/_emdash/api/auth/dev-bypass`;
  - call routes under `/_emdash/api/plugins/gathering/` with the
    `X-EmDash-Request: 1` header.
- A `file:` install is a **copy**, not a link: re-pack and re-run
  `pnpm add` after every change.
- The EmDash source is the API reference: `github.com/emdash-cms/emdash`,
  especially:
  - `packages/core/src/plugins/types.ts`
  - `packages/plugins/forms`
  - `packages/auth-atproto/src/routes/callback.ts`

### Quick reference

```
pnpm test        # vitest
pnpm typecheck   # tsc --noEmit
pnpm build       # tsc -p tsconfig.build.json → dist/
pnpm smoke       # pack + load both entries from the tarball in plain Node
cd sandbox && pnpm build && pnpm check-size && pnpm test && pnpm typecheck  # the registry build
# No deploy: a vX.Y.Z tag publishes to npm (release.yml). See README "Releasing".
```

### Packaging

- npm gets compiled `dist/` (plus `src/` for source maps), never raw `.ts`:
  Node refuses to strip types under `node_modules`, and the `./x.js`
  specifiers only exist after the build. `pnpm smoke` guards this.
- The admin entry (`./admin`) is compiled too (`jsx: "react-jsx"`). EmDash
  imports it from a virtual module Vite bundles for the browser
  (`virtual-modules.ts` `generateAdminRegistryModule`), so Vite could
  bundle it from `.tsx` source, but then the site's own JSX and
  `.js`→`.tsx` resolution would decide whether it works. Keep every
  `src/admin` import browser-safe and every server-entry import free of
  React.
- `PACKAGE_NAME` and `VERSION` in `src/index.ts` must equal `package.json`'s
  `name` and `version`; a test enforces both. The descriptor's
  `entrypoint` and `adminEntry` are built from `PACKAGE_NAME`.
- The smoke probe lives in a scratch dir under `node_modules/` (gitignored,
  so a killed run leaves nothing to commit) with its own `package.json`.
  Without that `package.json`, Node's package self-reference resolves the
  name to the repo's own `dist/`, and the test passes without touching the
  tarball.
- `release.yml` has two jobs. `verify` installs, tests, smokes and packs
  with read-only permissions; `publish` is the only job with
  `id-token: write`, installs no dependencies (so no lifecycle script ever
  sees the publishing token), and runs `npm publish ./package/<tgz>`. Keep
  the `./`: without it npm reads `package/x.tgz` as a GitHub `owner/repo`.
  A version with a `-` (a prerelease) goes out under the `next` dist-tag.

### Hot zones

- **`src/identity.ts`.** This is the trust boundary. Never accept a DID from
  a request body or query. Never add `atproto.invalid` to EmDash's
  self-signup allowed domains.
- **Route permissions in `src/index.ts`.** `tests/plugin.test.ts` pins the
  rules:
  - visitor routes declare `content:read`;
  - organizer routes declare nothing, which means Admin;
  - site-content editing declares `content:edit_any`;
  - `attendees` is the **only** public route. A public route gets no
    `ctx.user` (verified on 1.7.0), so it can only serve data that's
    public at every tier.
- **Routes that return `pluginResponse()`** (CSV) must declare
  `response: "raw"`. Without it EmDash wraps the response in JSON.
- **Broadcast sends are sequential and resumable.** Keep `runBroadcast`
  callback-driven (no storage, no network) and keep the "stop at the
  first retryable failure" rule: Retry depends on it. Email errors from
  `ctx.email` are retryable unless the provider sets `retryable: false`.
- **Spec §6 leak risks.** Invited and hidden sections live only in plugin
  storage. Never move them into EmDash content, which every signed-in
  Subscriber can read. Photo bytes live only in the private bucket
  (`photosBinding`), never the media library. Every section and photo read
  goes through `site/tier.ts` `canSee`; don't add a second visibility check
  or a bypass.
- **Photos are private-route only.** EmDash requires
  `X-EmDash-Request: 1` on private routes even for GET, so `<img src>`
  can't load them directly, and it forces `cache-control: private, no-store`.
  The site proxies them instead: its own `/media/site/[id]` endpoint calls
  `photos/file` server-side through `locals.emdash.handlePluginApiRoute`
  (no CSRF header needed) and sets its own cache header. Don't add a public
  photo route or signed URLs (Bryan, 2026-12-06).
- **Upload bytes are never trusted.** The type comes from the signature,
  metadata is stripped before storage, and the size is read from the
  stripped bytes. The 8 MiB photo cap is also EmDash's route body cap.
- **No regex validation in forms.** Organizer-written patterns would run on
  guest input in the site Worker (ReDoS). Don't bring `pattern` back.
- **Admin page access.** EmDash shows every plugin page to every admin
  user (no `minRole` on plugin nav items, and no guard on the plugin page
  route, as of 1.7.0). Wrap each page in `RequireRole` with the minimum
  role its routes need; the routes still enforce it. Keep the page list in
  `src/admin-config.ts` in sync with `src/admin/index.tsx` (a test pins
  it).
- **Admin CSS is precompiled.** Use kumo components and only Tailwind
  classes EmDash's `styles.css` defines. Check new classes against the
  scratch site's compiled stylesheet (`ms-11`, `pt-7` and `last:border-0`
  weren't there).
- **One `requestId` per broadcast compose.** It's the idempotency key;
  renew it only after a send goes out (or comes back "already sent").
- **Upstream EmDash contributions go through Bryan.** EmDash's AI policy
  forbids agents from opening design PRs, issues or discussion comments.

## Decision log

Architecturally significant decisions live in `docs/decisions/` as ADRs.
Lightweight in-the-moment decisions are captured in deciduous (`deciduous nodes`).

To capture a new decision: `/decision` (slash command).

## Notes for Claude

<!--
  Hard-won lessons that should NOT be re-learned.
  Examples: "the auth module looks like it should use X but it can't because Y",
  or "always run cargo fmt after editing parser.rs because the macros confuse
  rustfmt the first time."
-->

- Astro's `dev` server runs as a **daemon**, so `pkill` doesn't stop it.
  Use `pnpm exec astro dev stop`, or you'll keep testing stale code.
- After re-running `pnpm add file:…` in a scratch site, the dev server can
  keep serving the **old** plugin code from Vite's prebundle cache, even
  across `astro dev stop`/start. Delete `node_modules/.vite` and start with
  `astro dev --force`.
- A fresh scratch site refuses `/_emdash/api/auth/dev-bypass` with
  `SETUP_REQUIRED` until you call `/_emdash/api/setup/dev-bypass?content=0`.
- Set plugin settings (including secrets) with
  `PUT /_emdash/api/admin/plugins/<id>/settings` and `{ "values": { … } }`.
  The site's `.env` already holds an `EMDASH_ENCRYPTION_KEY`.
- Screenshotting the admin: Playwright with the cached Chromium
  (`~/Library/Caches/ms-playwright/chromium-1234/…`, pass `executablePath`).
  Every page load shows a "Welcome to EmDash" dialog until you click
  "Get Started". To test as an Editor, set the dev user's `role` to 40 in
  the local D1 SQLite (`.wrangler/state/v3/d1/…`, `users` table), sign in
  again with dev-bypass, then set it back to 50.
- In a scratch EmDash site, signing in a second user with a copied cookie
  jar regenerates the session and logs the first user out. Keep a separate
  jar per user.

<!-- deciduous:start -->
## Decision Graph Workflow

**THIS IS MANDATORY. Log decisions IN REAL-TIME, not retroactively.**

### Available Slash Commands

| Command | Purpose |
|---------|---------|
| `/decision` | Manage decision graph - add nodes, link edges, sync |
| `/recover` | Recover context from decision graph on session start |
| `/work` | Start a work transaction - creates goal node before implementation |
| `/document` | Generate comprehensive documentation for a file or directory |
| `/build-test` | Build the project and run the test suite |
| `/serve-ui` | Start the decision graph web viewer |
| `/sync-graph` | Export decision graph to GitHub Pages |
| `/decision-graph` | Build a decision graph from commit history |
| `/sync` | Multi-user sync - pull events, rebuild, push |

### Available Skills

| Skill | Purpose |
|-------|---------|
| `/pulse` | Map current design as decisions (Now mode) |
| `/narratives` | Understand how the system evolved (History mode) |
| `/archaeology` | Transform narratives into queryable graph |

### The Node Flow Rule - CRITICAL

The canonical flow through the decision graph is:

```
goal -> options -> decision -> actions -> outcomes
```

- **Goals** lead to **options** (possible approaches to explore)
- **Options** lead to a **decision** (choosing which option to pursue)
- **Decisions** lead to **actions** (implementing the chosen approach)
- **Actions** lead to **outcomes** (results of the implementation)
- **Observations** attach anywhere relevant
- Goals do NOT lead directly to decisions -- there must be options first
- Options do NOT come after decisions -- options come BEFORE decisions
- Decision nodes should only be created when an option is actually chosen, not prematurely

### The Core Rule

```
BEFORE you do something -> Log what you're ABOUT to do
AFTER it succeeds/fails -> Log the outcome
CONNECT immediately -> Link every node to its parent
AUDIT regularly -> Check for missing connections
```

### Behavioral Triggers - MUST LOG WHEN:

| Trigger | Log Type | Example |
|---------|----------|---------|
| User asks for a new feature | `goal` **with -p** | "Add dark mode" |
| Exploring possible approaches | `option` | "Use Redux for state" |
| Choosing between approaches | `decision` | "Choose state management" |
| About to write/edit code | `action` | "Implementing Redux store" |
| Something worked or failed | `outcome` | "Redux integration successful" |
| Notice something interesting | `observation` | "Existing code uses hooks" |

### Document Attachments

Attach files (images, PDFs, diagrams, specs, screenshots) to decision graph nodes for rich context.

```bash
# Attach a file to a node
deciduous doc attach <node_id> <file_path>
deciduous doc attach <node_id> <file_path> -d "Architecture diagram"
deciduous doc attach <node_id> <file_path> --ai-describe

# List documents
deciduous doc list              # All documents
deciduous doc list <node_id>    # Documents for a specific node

# Manage documents
deciduous doc show <doc_id>     # Show document details
deciduous doc describe <doc_id> "Updated description"
deciduous doc describe <doc_id> --ai   # AI-generate description
deciduous doc open <doc_id>     # Open in default application
deciduous doc detach <doc_id>   # Soft-delete (recoverable)
deciduous doc gc                # Remove orphaned files from disk
```

**When to suggest document attachment:**

| Situation | Action |
|-----------|--------|
| User shares an image or screenshot | Ask: "Want me to attach this to the current goal/action node?" |
| User references an external document | Ask: "Should I attach a copy to the decision graph?" |
| Architecture diagram is discussed | Suggest attaching it to the relevant goal node |
| Files not in the project are dropped in | Attach to the most relevant active node |

**Do NOT aggressively prompt for documents.** Only suggest when files are directly relevant to a decision node. Files are stored in `.deciduous/documents/` with content-hash naming for deduplication.

### CRITICAL: Capture VERBATIM User Prompts

**Prompts must be the EXACT user message, not a summary.** When a user request triggers new work, capture their full message word-for-word.

**BAD - summaries are useless for context recovery:**
```bash
# DON'T DO THIS - this is a summary, not a prompt
deciduous add goal "Add auth" -p "User asked: add login to the app"
```

**GOOD - verbatim prompts enable full context recovery:**
```bash
# Use --prompt-stdin for multi-line prompts
deciduous add goal "Add auth" -c 90 --prompt-stdin << 'EOF'
I need to add user authentication to the app. Users should be able to sign up
with email/password, and we need OAuth support for Google and GitHub. The auth
should use JWT tokens with refresh token rotation.
EOF

# Or use the prompt command to update existing nodes
deciduous prompt 42 << 'EOF'
The full verbatim user message goes here...
EOF
```

**When to capture prompts:**
- Root `goal` nodes: YES - the FULL original request
- Major direction changes: YES - when user redirects the work
- Routine downstream nodes: NO - they inherit context via edges

**Updating prompts on existing nodes:**
```bash
deciduous prompt <node_id> "full verbatim prompt here"
cat prompt.txt | deciduous prompt <node_id>  # Multi-line from stdin
```

Prompts are viewable in the web viewer.

### CRITICAL: Maintain Connections

**The graph's value is in its CONNECTIONS, not just nodes.**

| When you create... | IMMEDIATELY link to... |
|-------------------|------------------------|
| `outcome` | The action that produced it |
| `action` | The decision that spawned it |
| `decision` | The option(s) it chose between |
| `option` | Its parent goal |
| `observation` | Related goal/action |
| `revisit` | The decision/outcome being reconsidered |

**Root `goal` nodes are the ONLY valid orphans.**

### Quick Commands

```bash
deciduous add goal "Title" -c 90 -p "User's original request"
deciduous add action "Title" -c 85
deciduous link FROM TO -r "reason"  # DO THIS IMMEDIATELY!
deciduous serve   # View live (auto-refreshes every 30s)
deciduous sync    # Export for static hosting

# Metadata flags
# -c, --confidence 0-100   Confidence level
# -p, --prompt "..."       Store the user prompt (use when semantically meaningful)
# -f, --files "a.rs,b.rs"  Associate files
# -b, --branch <name>      Git branch (auto-detected)
# --commit <hash|HEAD>     Link to git commit (use HEAD for current commit)
# --date "YYYY-MM-DD"      Backdate node (for archaeology)

# Branch filtering
deciduous nodes --branch main
deciduous nodes -b feature-auth
```

### CRITICAL: Link Commits to Actions/Outcomes

**After every git commit, link it to the decision graph!**

```bash
git commit -m "feat: add auth"
deciduous add action "Implemented auth" -c 90 --commit HEAD
deciduous link <goal_id> <action_id> -r "Implementation"
```

The `--commit HEAD` flag captures the commit hash and links it to the node. The web viewer will show commit messages, authors, and dates.

### Git History & Deployment

```bash
# Export graph AND git history for web viewer
deciduous sync

# This creates:
# - docs/graph-data.json (decision graph)
# - docs/git-history.json (commit info for linked nodes)
```

To deploy to GitHub Pages:
1. `deciduous sync` to export
2. Push to GitHub
3. Settings > Pages > Deploy from branch > /docs folder

Your graph will be live at `https://<user>.github.io/<repo>/`

### Branch-Based Grouping

Nodes are auto-tagged with the current git branch. Configure in `.deciduous/config.toml`:
```toml
[branch]
main_branches = ["main", "master"]
auto_detect = true
```

### Audit Checklist (Before Every Sync)

1. Does every **outcome** link back to what caused it?
2. Does every **action** link to why you did it?
3. Any **dangling outcomes** without parents?

### Git Staging Rules - CRITICAL

**NEVER use broad git add commands that stage everything:**
- ❌ `git add -A` - stages ALL changes including untracked files
- ❌ `git add .` - stages everything in current directory
- ❌ `git add -a` or `git commit -am` - auto-stages all tracked changes
- ❌ `git add *` - glob patterns can catch unintended files

**ALWAYS stage files explicitly by name:**
- ✅ `git add src/main.rs src/lib.rs`
- ✅ `git add Cargo.toml Cargo.lock`
- ✅ `git add .claude/commands/decision.md`

**Why this matters:**
- Prevents accidentally committing sensitive files (.env, credentials)
- Prevents committing large binaries or build artifacts
- Forces you to review exactly what you're committing
- Catches unintended changes before they enter git history

### Session Start Checklist

```bash
deciduous check-update    # Update needed? Run 'deciduous update' if yes
deciduous nodes           # What decisions exist?
deciduous edges           # How are they connected? Any gaps?
deciduous doc list        # Any attached documents to review?
git status                # Current state
```

### Multi-User Sync

Sync decisions with teammates via event logs:

```bash
# Check sync status
deciduous events status

# Apply teammate events (after git pull)
deciduous events rebuild

# Compact old events periodically
deciduous events checkpoint --clear-events
```

Events auto-emit on add/link/status commands. Git merges event files automatically.
<!-- deciduous:end -->
