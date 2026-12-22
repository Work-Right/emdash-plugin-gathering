# Sandbox spike: findings

EPG-16, 2026-12-22. Throwaway plugin on EmDash 1.8.0 with
`@emdash-cms/plugin-test` 0.2.16, which runs the production sandbox wrapper and
bridge in local `workerd`. It reused `ledger.ts`, `strip-metadata.ts`,
`image-size.ts`, `photo-types.ts` and `identity.ts` unmodified.

**The test host does not enforce Cloudflare's 50 ms CPU or 30-call limits.**
Calls were counted by hand. CPU limits still need a real deployment.

| # | Question | Result |
|---|---|---|
| 1 | Bundle size | Fits. The same small schema costs 454 KB with `zod`, 18.6 KB with `zod/mini`, 4.8 KB with `valibot`. Our code is 69 KB, before the Block Kit pages; the cap is 128 KB. |
| 2 | Visitor identity | Works. A Subscriber's DID came through, a DID-shaped caller was refused unless `siteGuests` was on, and an anonymous request got 401. The guest case passed the caller through the test host, not buildtreat's in-process call. |
| 3 | Photos | Work at 1, 3 and 5 MB: metadata gone, bytes served back at the stored length, original deleted, 5 to 11 calls. **CPU is unproven:** in Node, a cold run took about 32 to 36 ms for stripping and encoding alone, close to the 50 ms cap. |
| 4 | Broadcasts | Work. 25 recipients in 4 batches, one email each; a resubmit with the same id sent nothing. |
| 5 | Form editor | Add, edit, reorder and a conditional field work at the route level. Not looked at in a browser. |
| 6 | CSV download | No direct way. A Block Kit link sends no `X-EmDash-Request` header, and private routes require it. |
| 7 | Plugin id | A registry install gets an id derived from the publisher's DID and the slug, not `gathering`. |

## What changes in the design

- **Task names must be unique per batch.** EmDash deletes a one-shot task after
  it succeeds, by row. A task that reschedules itself under its own name is
  deleted with it, and the broadcast stops silently after one batch. The spike
  hit this.
- **About 11 emails a minute, not a burst.** The scheduler fires once a minute
  on Cloudflare. At three calls per email plus overhead (including two to claim
  the run), a batch is 7. Renewing the lease once per batch instead of per
  email is safe, because a batch can't outlive 30 s and the lease is 10
  minutes; that makes it about 11 (not yet run). 100 guests take roughly 10
  minutes. The send page must say so.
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

## Still open

Run photo import (1, 3, 5 MB) and a broadcast batch on a deployed Cloudflare
Worker with the real limits. If 3 MB fails on CPU, split the import into a
strip step and one step per chunk, or lower the cap.
