# Sandbox spike: findings

EPG-16, 2026-12-22. Throwaway plugin on EmDash 1.8.0 with
`@emdash-cms/plugin-test` 0.2.16, which runs the production sandbox wrapper and
bridge in local `workerd`. It reused `ledger.ts`, `strip-metadata.ts`,
`image-size.ts`, `photo-types.ts` and `identity.ts` unmodified.

The test host does not enforce Cloudflare's 50 ms CPU or 30-call limits, so
photos, identity and a broadcast were run again on a temporary deployed
Cloudflare site (Workers Paid). Controls there confirmed both limits were on: a
busy loop was stopped with "Worker exceeded CPU time limit", and the 31st bridge
call was refused.

| # | Question | Result |
|---|---|---|
| 1 | Bundle size | Fits. The same small schema costs 454 KB with `zod`, 18.6 KB with `zod/mini`, 4.8 KB with `valibot`. Our code is 69 KB, before the Block Kit pages; the cap is 128 KB. |
| 2 | Visitor identity | Works. A Subscriber's DID came through, a DID-shaped caller was refused unless `siteGuests` was on, and an anonymous request got 401. On Cloudflare, the guest case used buildtreat's path, `handlePluginApiRoute` in `withEmDashRuntime`. |
| 3 | Photos | Work under the real limits. Six imports each at 3, 5 and 8 MB, 18 of 18 stored and served back at full length, in 0.7 to 2.3 s. Locally: metadata gone, original deleted, 5 to 11 calls for 1 to 5 MB. Test images were synthetic JPEGs. |
| 4 | Broadcasts | Work under the real limits, driven by Cloudflare's minute trigger: 25 recipients in three batches (11, 11, 3), one email each. A test transport swallowed the email. A resubmit with the same id sent nothing (local). |
| 5 | Form editor | Add, edit, reorder and a conditional field work at the route level. Not looked at in a browser. |
| 6 | CSV download | No direct way. A Block Kit link sends no `X-EmDash-Request` header, and private routes require it. |
| 7 | Plugin id | A registry install gets an id derived from the publisher's DID and the slug, not `gathering`. |

## What changes in the design

- **Task names must be unique per batch.** EmDash deletes a one-shot task after
  it succeeds, by row. A task that reschedules itself under its own name is
  deleted with it, and the broadcast stops silently after one batch. The spike
  hit this.
- **11 emails a minute, not a burst.** The scheduler fires once a minute on
  Cloudflare, and a batch has 30 calls: six for overhead (including two to claim
  the run), two per email, and a little spare. This drops the per-email lease
  renewal, which is safe because a batch can't outlive 30 s and the lease is 10
  minutes. 100 guests take about 10 minutes, and the send page must say so. A
  DM costs more calls, so fewer go out per minute.
- **Collection names are lowercase with underscores.** `broadcastRecipients`
  becomes `broadcast_recipients` in the sandboxed build, so the shared code
  takes collections as arguments rather than by name.
- **No in-place switch from native.** The route URLs and storage namespace
  differ. Moving a site needs an export and import. Site code must take the
  plugin id from configuration.
- **CSV:** the page shows the CSV in a multi-line text field to copy, until
  EmDash has a download path.
- **Thrown errors** arrive as 400 `ROUTE_ERROR` whatever status they carry,
  which confirms returning errors as data.
- **Validator:** `valibot`, on size.

- **Photo cap: 8 MB**, the same as native, instead of 3 MB. Each photo takes
  about a third more than its size in the database, so the README should say so.
- **A new site's first scheduled run can be late.** The minute trigger took about
  7 minutes to start after the test deploy. The send page should run the first
  batch itself, as designed, and not call a broadcast stalled too early.

## Still open

- The Block Kit pages haven't been looked at in a browser.
- DM batches weren't run, so their real rate is unknown.
- The temporary site and its Worker, D1, R2 and KV resources were deleted.
