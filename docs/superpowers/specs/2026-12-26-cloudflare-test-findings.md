# Sandboxed build on Cloudflare: findings

EPG-26, 2026-12-26. The sandboxed plugin as merged in `1f2e3fb`, on a temporary
EmDash 1.8.0 site (Workers Paid) with every list at its cap. Guests, images and
answers were made up. A test transport swallowed the email and a stand-in
answered for Bluesky. No DMs were sent.

EmDash's runner was patched to log each plugin run's CPU time and calls, which
adds a little to both the CPU and the time. Cloudflare's limits for a run are
50 ms of CPU, 30 calls and 30 s.

## Results

| What | Most CPU | Most calls | Longest | Result |
|---|---|---|---|---|
| Guest sections: 200 sections, 200 updates, 496 photos | 8 ms | 12 | 0.7 s | Pass |
| Who's coming: 199 cards, no profiles cached | 10 ms | 13 | 0.5 s | Pass |
| `me`, `register`, `decline`, `waitlist/join` | 4 ms | 9 | 0.4 s | Pass |
| Every admin page and widget, with a 200-question form | 16 ms | 11 | 0.4 s | Pass |
| CSV: 501 lines in 14 parts | 14 ms | 3 | 0.3 s | Pass |
| Send a broadcast, 800 people known, 449 recipients | 26 ms | 19 | 1.4 s | Pass |
| One broadcast batch (8 emails) | 10 ms | 23 | 2.9 s | Pass |
| Import a photo, 1 MB | 28 ms | 21 | 1.1 s | Pass |
| Import a photo, 3 MB | **71 ms** | 23 | 1.9 s | Works, over the CPU limit |
| Import a photo, 5 MB | **91 ms** | 23 | 2.2 s | Works, over the CPU limit |
| Import a photo, 8 MB | **205 ms** | 25 | 3.2 s | Works, over the CPU limit |
| Guest opens one photo, 1 / 3 / 5 / 8 MB | 3 / 23 / 37 / **71 ms** | 7 | 0.9 s | Works, 8 MB over the CPU limit |

These are single requests. No run made more than 25 calls.

## Problems

### Many large photos at once overload the database

Photos are stored in the site's D1 database. Opened in bursts, some came back as
500 with `D1 DB is overloaded. Too many resources consumed within a 10 second
window.` Any storage call can fail then, not just photo reads.

| Photo size | Requests | At once | Failed |
|---|---|---|---|
| 8 MB | 24 each | 1, 2, 3, 4 | 0 |
| 8 MB | 60, then 48 | 6 | 20, then 0 |
| 8 MB | 60 | 12 | 21 |
| 5 MB | 60 | 6 | 0 |
| 3 MB | 60, then 90 | 12 | 0 |
| 1 MB | 200 | 12 | 0 |
| 1 MB | 300 | 24 | 52 |

The 12- and 24-at-once rows had a pause before them; the others didn't. Repeats without a pause failed more often, down to 3 MB at 12 at
once. The ceiling is roughly 250 MB in ten seconds for the whole site. A page of
thirty 3 MB photos is 90 MB, so three guests opening it together could reach it.
The home page answered 200 to all 58 requests during one overload.

### Photo imports go over 50 ms of CPU

None was stopped, including 24 imports of 8 MB within about two minutes (50 to
76 ms each). Earlier one-off imports cost more, up to 205 ms, for reasons this test didn't show.
Cloudflare's docs say an isolate has "some built-in flexibility" for going over
the limit infrequently, but that a Worker that hits it consistently is stopped.
So this works today without being promised. A stopped import is safe: the timer
finishes it.

Timed locally, our own work on an 8 MB JPEG (stripping, base64, comparing) is
about 15 ms. The rest is most likely moving the bytes in and out of the sandbox,
so only smaller photos, or fewer trips, would bring it down.

## Being cut off

A run was stopped by Cloudflare itself, by looping until it hit the CPU limit.

- **Broadcast to 100 people, third batch killed right after an email went out.**
  All 100 were emailed once each. That one person shows as "May have arrived",
  and nobody was sent to twice. The broadcast paused for 17 minutes before
  EmDash's retry got past the 10-minute lease, then finished on its own. Without
  the kill, 8 people a minute makes 100 people about 13 minutes.
- **Import killed before the photo's row was saved.** The original stayed, no
  photo showed, and the page warned about it. The timer finished it.
- **Import killed right after the original was deleted.** The photo stayed
  hidden from guests until the timer finished it.
- **Import killed just before its record was cleared.** The original was already
  gone and the photo showing. The timer cleared the record.
- **No photo data was left without a photo.**

## Originals' public links

All 11 links checked answered 200 before the import and 404 once it finished,
both as they were and with a query string to get past caches. No answer carried a
Cloudflare cache header. EmDash serves these files with `max-age=0,
must-revalidate`, so a browser has to check again. At the end the media bucket
was empty. This was on a `workers.dev` address; a site with its own domain and
cache rules may differ.

## The timer starts late on a new site

The first scheduled run came about 12 minutes after the first deploy (7 in the
spike). Until then no broadcast goes out and no import is retried.

## Suggested next

1. Lower the photo cap from 8 MB to 3 MB, and say in the README to resize photos
   to about 1 MB first. This is a product decision, so nothing has changed yet.
2. Tell sites to let each guest's browser cache photos in the endpoint that
   serves them, so a second visit doesn't read the database again.
3. Say in the README that a new site's first broadcast can take 15 minutes to
   start.

## Not covered

- Bluesky DMs, and Bluesky's real answer times.
- Real photographs: the images were synthetic, with real structure and EXIF.
- More than one region, or a database already busy with other work.

## Clean-up

Deleted by ID, then looked up again: the Worker (with its Durable Object
namespace), the D1 database, the KV namespace and the R2 bucket. All gone.
