import type { FormDefinition } from "../forms/types.js";
import { isDid, normalizeHandle } from "../identity.js";
import { HANDLE_RE } from "../invites.js";
import { emailOf, isEmail } from "../messaging/email.js";
import type { Invite, Registration, RegistrationStatus, WaitlistEntry } from "../storage.js";

/**
 * Who a broadcast reaches. Pure: callers load invites and the active form's
 * registrations, and these functions decide. Ported from buildtreat's
 * messaging/audiences.ts, with audiences rebuilt on plugin data.
 */

/**
 * Email needs an address (from the registration's email field) and dedupes
 * on it. A DM needs a DID or a handle (resolved at send time), so it
 * reaches people who never registered.
 */
export const CHANNELS = ["email", "dm"] as const;
export type Channel = (typeof CHANNELS)[number];

export const AUDIENCES = ["invited", "confirmed", "declined", "no_response", "waitlist"] as const;
export type Audience = (typeof AUDIENCES)[number];

export const audienceLabels: Record<Audience, string> = {
	invited: "Everyone invited",
	confirmed: "Confirmed",
	declined: "Declined",
	no_response: "Invited, no response",
	waitlist: "Waitlist",
};

/** Everyone the plugin knows: invitees and registrants, once each. */
export interface Person {
	/** The DID; `handle:<handle>` for a handle invite not yet pinned. */
	key: string;
	did: string | null;
	handle: string | null;
	/** From the registration's email field, else the waitlist entry's; null without either. */
	email: string | null;
	/** Holds an allow invite or a late pass. */
	invited: boolean;
	/** Registration status on the active form; null without one. */
	status: RegistrationStatus | null;
	/** Has a `waiting` waitlist entry. */
	waiting: boolean;
}

/** One address on one broadcast. `key` is unique within the broadcast. */
export interface Recipient {
	key: string;
	did: string | null;
	handle: string | null;
	email: string | null;
}

/**
 * Merge invites with registrations and the waitlist. Registrations and
 * waitlist entries are keyed by DID; an invite joins its person by DID, else
 * (not yet pinned) by handle. An allow invite and a late pass for one person
 * collapse into one entry. A waitlist entry's email (promoted or not) fills
 * in for a missing registration email.
 */
export function buildPeople(
	invites: Invite[],
	registrations: Registration[],
	form: FormDefinition | null,
	waitlist: WaitlistEntry[] = [],
): Person[] {
	const byKey = new Map<string, Person>();
	const byHandle = new Map<string, Person>();
	const add = (p: Person) => {
		byKey.set(p.key, p);
		if (p.handle) byHandle.set(p.handle, p);
	};

	for (const r of registrations) {
		add({
			key: r.did,
			did: r.did,
			handle: r.handle,
			email: form ? emailOf(form, r) : null,
			invited: false,
			status: r.status,
			waiting: false,
		});
	}
	for (const w of waitlist) {
		const waiting = w.status === "waiting";
		const existing = byKey.get(w.did);
		if (existing) {
			existing.waiting ||= waiting;
			existing.email ??= w.email;
			if (!existing.handle && w.handle) {
				existing.handle = w.handle;
				byHandle.set(w.handle, existing);
			}
			continue;
		}
		add({ key: w.did, did: w.did, handle: w.handle, email: w.email, invited: false, status: null, waiting });
	}
	for (const inv of invites) {
		const existing = inv.did ? byKey.get(inv.did) : inv.handle ? byHandle.get(inv.handle) : undefined;
		if (existing) {
			existing.invited = true;
			if (!existing.handle && inv.handle) {
				existing.handle = inv.handle;
				byHandle.set(inv.handle, existing);
			}
			continue;
		}
		if (!inv.did && !inv.handle) continue;
		add({
			key: inv.did ?? `handle:${inv.handle}`,
			did: inv.did,
			handle: inv.handle,
			email: null,
			invited: true,
			status: null,
			waiting: false,
		});
	}
	return [...byKey.values()].sort((a, b) => (a.handle ?? a.key).localeCompare(b.handle ?? b.key));
}

export function audienceMembers(audience: Audience, people: Person[]): Person[] {
	switch (audience) {
		case "invited":
			return people.filter((p) => p.invited);
		case "confirmed":
			return people.filter((p) => p.status === "confirmed");
		case "declined":
			return people.filter((p) => p.status === "declined");
		case "no_response":
			return people.filter((p) => p.invited && p.status === null);
		case "waitlist":
			// Still asking in: a waiting entry and no invite since.
			return people.filter((p) => p.waiting && !p.invited);
	}
}

const toRecipient = (p: Recipient): Recipient => ({ key: p.key, did: p.did, handle: p.handle, email: p.email });

/** A known person on `channel`; on email, null when they have no address. */
function reachable(p: Person, channel: Channel): Recipient | null {
	return channel === "dm" || p.email ? toRecipient(p) : null;
}

/** Someone the plugin doesn't know: an address on email, a DID or handle on DM. */
function adHoc(entry: string, handle: string, channel: Channel): Recipient | null {
	if (channel === "email") {
		return isEmail(entry) ? { key: `email:${entry.toLowerCase()}`, did: null, handle: null, email: entry } : null;
	}
	if (isDid(entry)) return { key: entry, did: entry, handle: null, email: null };
	if (HANDLE_RE.test(handle)) return { key: `handle:${handle}`, did: null, handle, email: null };
	return null;
}

/**
 * Hand-picked extras: a known person (by key, DID or handle) on either
 * channel, or someone new: an email address on email, a DID or handle on
 * DM. Duplicates are dropped; anything unusable comes back in `bad`,
 * including, on email, a known person with no address.
 */
export function resolveExtras(
	entries: string[],
	people: Person[],
	channel: Channel,
): { ok: true; recipients: Recipient[] } | { ok: false; bad: string[] } {
	const byKey = new Map(people.map((p) => [p.key, p]));
	const byDid = new Map(people.filter((p) => p.did).map((p) => [p.did!, p]));
	const byHandle = new Map(people.filter((p) => p.handle).map((p) => [p.handle!, p]));
	const out = new Map<string, Recipient>();
	const bad: string[] = [];

	for (const raw of entries) {
		const entry = raw.trim();
		if (!entry) continue;
		const handle = normalizeHandle(entry);
		const known =
			byKey.get(entry) ?? (isDid(entry) ? byDid.get(entry) : undefined) ?? byHandle.get(handle);
		const r = known ? reachable(known, channel) : adHoc(entry, handle, channel);
		if (r) out.set(r.key, out.get(r.key) ?? r);
		else bad.push(entry);
	}
	return bad.length ? { ok: false, bad } : { ok: true, recipients: [...out.values()] };
}

/**
 * The list a broadcast snapshots: the audience (or nobody, for extras
 * only), then extras not already in it. An audience row wins over an
 * extra with the same key, except that a missing email takes the extra's.
 * Email then drops rows without an address and collapses shared ones
 * (first wins, case-insensitive); DM keeps every row it can address.
 */
export function recipientsFor(
	audience: Audience | null,
	people: Person[],
	extras: Recipient[],
	channel: Channel,
): Recipient[] {
	const merged = new Map<string, Recipient>();
	for (const p of audience ? audienceMembers(audience, people) : []) merged.set(p.key, toRecipient(p));
	for (const x of extras) {
		const base = merged.get(x.key);
		if (!base) merged.set(x.key, toRecipient(x));
		else if (!base.email && x.email) merged.set(x.key, { ...base, email: x.email });
	}
	const rows = [...merged.values()];
	if (channel === "dm") return rows.filter((r) => r.did || r.handle);
	const seen = new Set<string>();
	return rows.filter((r) => {
		const addr = r.email?.trim().toLowerCase();
		if (!addr || seen.has(addr)) return false;
		seen.add(addr);
		return true;
	});
}

export interface AudienceCount {
	id: Audience;
	label: string;
	/** Reachable recipients per channel. */
	counts: Record<Channel, number>;
}

export function audienceCounts(people: Person[]): AudienceCount[] {
	return AUDIENCES.map((id) => ({
		id,
		label: audienceLabels[id],
		counts: {
			email: recipientsFor(id, people, [], "email").length,
			dm: recipientsFor(id, people, [], "dm").length,
		},
	}));
}
