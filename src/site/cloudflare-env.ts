/**
 * The Worker env, from Cloudflare's runtime module. Kept in its own file
 * and loaded with a dynamic import (see bucket.ts), the same arrangement as
 * EmDash's cloudflare-email plugin, so nothing outside a Workers runtime
 * (tests, Node) ever evaluates the `cloudflare:workers` import.
 */
export { env } from "cloudflare:workers";
