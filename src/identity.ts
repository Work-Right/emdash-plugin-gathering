/**
 * Visitor identity. Every access decision in this plugin is keyed by DID.
 *
 * EmDash's plugin `UserInfo` has no DID field. Atmosphere Login
 * (`@emdash-cms/auth-atproto`, routes/callback.ts) creates atproto users with
 * the synthetic email `did-<method>-<id>@atproto.invalid` (every `:` replaced
 * by `-`). `didFromUser` recovers the DID from that, and is the only place in
 * the plugin that does. Replace it once EmDash exposes linked accounts to
 * plugins (chainlink buildtreat#158).
 *
 * Trust boundary (reviewed against emdash 1.7.0): the email column is not
 * self-editable. Only `PUT /_emdash/api/admin/users/:id` (Admin) changes it.
 * Signup and magic-link flows require receiving mail, which can't happen at
 * the reserved `.invalid` TLD. Forging a DID therefore needs an Admin, who is
 * already fully trusted, or an Admin adding `atproto.invalid` to the
 * self-signup allowed domains, which the README forbids.
 */

const SYNTHETIC = /^did-(plc|web)-([a-z0-9._%-]+)@atproto\.invalid$/i;

export function normalizeHandle(handle: string): string {
	return handle.trim().replace(/^@/, "").toLowerCase();
}

export function isDid(value: string): boolean {
	return /^did:(plc|web):[a-z0-9._:%-]+$/i.test(value);
}

export function didFromUser(user: { email: string } | null | undefined): string | null {
	const match = user ? SYNTHETIC.exec(user.email) : null;
	if (!match) return null;
	const [, method, id] = match;
	if (!method || !id) return null;
	if (method.toLowerCase() === "plc") {
		// did:plc identifiers are base32 and never contain '-' or ':'.
		const did = `did:plc:${id}`;
		return /^did:plc:[a-z2-7]+$/i.test(did) ? did : null;
	}
	// did:web: ':' (port/path separators) and '-' both became '-'. Only an
	// id without '-' round-trips unambiguously.
	if (id.includes("-")) return null;
	const did = `did:web:${id}`;
	return isDid(did) ? did : null;
}

export type Tier = "organizer" | "invited" | "public";

/** EmDash role levels: 10 Subscriber, 20 Contributor, 30 Author, 40 Editor, 50 Admin. */
export const EDITOR_ROLE = 40;

/** Editors and Admins see organizer-tier content; registrant data stays behind `plugins:manage`. */
export function viewerTier(role: number | null, invited: boolean): Tier {
	if (role !== null && role >= EDITOR_ROLE) return "organizer";
	return invited ? "invited" : "public";
}
