# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Internal
- `sandbox/`: a sandboxed build for EmDash's plugin registry, serving the guest routes. Not published, and not in the npm package (EPG-19).

### Changed
- Input is validated with valibot, now a dependency of the package, instead of zod. Routes, statuses and error codes are the same; the wording inside `error.details` for malformed input is different (EPG-17).
- Published as the unscoped `emdash-plugin-gathering`: the `@work-right` npm scope isn't available. The descriptor's `entrypoint` and `adminEntry` use the new name, and the README points at the unscoped `emdash-plugin-comail` (#13).

### Fixed
- The package loads once installed from npm: `dist/` is compiled with `tsc` (both entries, the admin one with `jsx: "react-jsx"`) with type declarations and source maps, and `exports` points there instead of raw `.ts` (#13).

### Added
- Broadcasts understand errors from sandboxed email plugins. EmDash's sandboxes drop `code` and `retryable`, so a plugin can put them at the start of the message (`[email-error/1 code=… retryable=false] …`). One refused address then fails that recipient instead of stopping the run. See README "Broadcasts" (EPG-18).
- `pnpm smoke`: packs the tarball, installs it in a scratch `node_modules`, and loads both entries by package name in plain Node. CI runs it on every PR (#13).
- A tag-triggered npm release workflow with trusted publishing and provenance; see README "Releasing" (#13).

## [0.5.0] - 2026-12-06

### Added
- Invites, late passes, waitlist, the registration form engine, registrations, CSV export and the buildtreat import.
- Broadcasts by email (`ctx.email`) and Bluesky DM, with a resumable per-recipient ledger.
- Invited and hidden sections, private photos and who's coming.
- Admin pages and a dashboard widget in EmDash's admin.
- Site-asserted guests (`siteGuests` option, off by default).
