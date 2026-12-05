/** Minimal typing for Cloudflare's runtime module; the plugin only reads bindings by name. */
declare module "cloudflare:workers" {
	export const env: Record<string, unknown>;
}
