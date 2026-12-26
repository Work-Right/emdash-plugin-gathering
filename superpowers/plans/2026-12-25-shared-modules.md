# Shared modules without `emdash` or `zod` at runtime

Step 2 of `../specs/2026-12-22-sandboxed-registry-design.md` (EPG-17).

**Goal:** everything the sandboxed build will reuse, route handlers included,
loads without the full `emdash` package or zod. The npm plugin's routes,
statuses, error codes and stored data stay as they are.

## Rules

- Shared code is all of `src/` except the native files: `index.ts`,
  `native.ts`, `site/r2-bucket.ts`, `site/cloudflare-env.ts` and `admin/`.
- Shared code may import types from `emdash`, and at runtime only `valibot` and
  `emdash/plugin` (1 KB, no dependencies; the sandbox runtime provides it too).
- `src/messaging/email.ts` isn't touched: another change to it is coming.

## Pieces

| File | Job |
|---|---|
| `src/errors.ts` | `GatheringError(code, message, status, details)` with the same factory methods as `PluginRouteError` |
| `src/validation.ts` | `object`, `looseObject`, `record`, `isoDateTime`, and `parseInput(schema, input)`, which throws `VALIDATION_ERROR` (400) |
| `src/native.ts` | `nativeRoute(handler, input?)`: validates before the handler runs, and turns `GatheringError` into `PluginRouteError` |
| `src/site/r2-bucket.ts` | The R2 binding lookup, moved out of `site/bucket.ts`, which keeps the `PhotoBucket` type |

EmDash validates `route.input` with zod and formats the failure with zod. Rather
than imitate a zod schema, the native routes stop declaring `input` and
`nativeRoute` does the same job at the same point: before the handler, answering
400 `VALIDATION_ERROR`, "Invalid request body", with `details` in the same
shape. The wording inside `details` changes, because zod wrote it.

## Where valibot differs from zod

Each needs a helper or a test:

- `v.object` and `v.record` accept arrays; zod doesn't.
- `v.record` silently drops keys such as `constructor`, which is a legal field
  name.
- `v.number` accepts `Infinity` (JSON `1e999`).
- `v.isoTimestamp` accepts dates that don't exist, such as 30 February.
- `v.unknown()` in an object needs its key to be present.

## Steps

1. Tests first: `errors`, `validation`, `native`, and a boundary test that parses
   every shared file's imports.
2. Add the three modules and move the R2 lookup.
3. Convert `forms/*`, `registrations`, `site/*` and `routes/*`; wire `index.ts`.
4. Run old and new schemas side by side over a large set of inputs (throwaway
   script) and compare accept/reject and parsed output.
5. Tests, typecheck, build, smoke, bundle size, then a scratch EmDash site
   running the packed plugin.
6. Code review, then the PR.
