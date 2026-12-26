# EmDash gaps worth proposing upstream

What EmDash (checked at 1.8.0, 2026-12-22) lacks that this plugin already does
natively or has to work around in a sandbox. EPG-15.

**Who does what.** EmDash requires an accepted design PR before any feature
PR. Its AI policy says an agent can draft a proposal, but a person must review,
edit, disclose and open it, and must write every comment on Discussions, issues
and design PRs. An agent can help with an implementation PR once Bryan
authorizes that specific one.

| # | Gap | What we do instead | Existing thread | Next step |
|---|---|---|---|---|
| 1 | Private plugin files: no plugin-owned byte storage outside the public media route | Base64 chunks in plugin storage, in the site's database | None found | Ideas Discussion, then an RFC. It adds a storage and security surface. |
| 2 | Block Kit pages have no file input or media picker (`media_picker` works only in Portable Text fields) | Upload in the Media Library, then pick from a list | None found; [#5405](https://github.com/emdash-cms/emdash/discussions/5405) is related | Feature plan: allow the existing `media_picker` on plugin pages. The smallest one here. |
| 3 | Block Kit can't show or download a private route's response | No previews; CSV download is unsolved | [#4754](https://github.com/emdash-cms/emdash/discussions/4754), open | Add our photo and CSV cases there |
| 4 | Sandboxed routes can't return an expected error with an HTTP status | Errors returned as data with status 200. A thrown error always arrives as 400 `ROUTE_ERROR` (confirmed in the spike) | None found | Feature plan |
| 5 | Plugins can't see a user's linked atproto DID | Parse the synthetic email (`src/identity.ts`) | None found; tracked as EPG-4 | Ideas Discussion. It exposes identity data, so expect an RFC. |
| 6 | Plugin pages are listed for roles that can't open them | `RequireRole` on each page | [#3034](https://github.com/emdash-cms/emdash/discussions/3034); the [custom-roles RFC](https://github.com/emdash-cms/emdash/blob/main/proposals/custom-roles.md), accepted, covers it | Nothing to propose. The field's shape is still open in #3034. |
| 7 | `media.delete` answers `true` for a sandboxed plugin even when removing the stored file failed (it's only logged), and `/_emdash/api/media/file/<key>` then still serves it to anyone. The plugin never sees that key or link, so it can't check | Confirm that the library entry is gone, and tell organizers to open the original's link after an import | Not searched yet | Report the failure to the caller. Could be a direct bug fix; Bryan decides. |

**Possible bug, direct PR allowed.** A one-shot `cron` task that reschedules
itself under its own name from its handler is deleted when the handler
succeeds (`packages/core/src/plugins/cron.ts`), so the new schedule is lost with
no error. We hit this in the spike. Bryan needs to reproduce it before it's
reported; the fix is probably to delete the row only if its schedule is
unchanged.

The Cloudflare limit of 30 calls per invocation is a platform limit, so it
isn't listed: batching is the right answer.

Suggested order: the `cron` fix, then 2 (small, and most useful to other plugins), then 3 and
4, then 1. Wait for the spike before writing 1 and 4, so the proposals carry
real measurements.
