import type { StorageCollection } from "emdash";

import type { Audience, Channel, Recipient } from "./broadcasts/audiences.js";
import type { Answers, FormDefinition } from "./forms/types.js";

/**
 * Plugin storage collections. Queries may filter and order only on these
 * indexed fields (EmDash plugin storage), at most 100 rows per page.
 */
export const STORAGE = {
	invites: { indexes: ["kind", "did", "handle"] },
	forms: { indexes: ["status", "updatedAt"], uniqueIndexes: ["slug"] },
	registrations: { indexes: ["status", "formId", "updatedAt"] },
	broadcasts: { indexes: ["createdAt", "channel"] },
	broadcastRecipients: { indexes: ["broadcastId", "status", "order"] },
	sections: { indexes: ["kind", "position", "publishedAt"] },
	photos: { indexes: ["sectionId", "position"] },
	featured: { indexes: ["shown", "position"] },
	waitlist: { indexes: ["status", "createdAt"] },
};

export type InviteKind = "allow" | "latePass";

/** An allowlist entry or a late pass, added by handle or by DID. */
export interface Invite {
	kind: InviteKind;
	/** Normalized handle when added by handle; null when added by DID. */
	handle: string | null;
	/** Added by DID, or pinned on the first verified-handle match. */
	did: string | null;
	createdAt: string;
}

export type WaitlistStatus = "waiting" | "promoted";

/** A signed-in guest without an invite asking in. Keyed by DID. */
export interface WaitlistEntry {
	did: string;
	/** Appview-verified at join (or since, from `me`). Display only: promotion is by DID. */
	handle: string | null;
	email: string;
	status: WaitlistStatus;
	createdAt: string;
	/** First promotion; cleared if they rejoin after their invite was removed. */
	promotedAt: string | null;
}

export type FormStatus = "draft" | "active" | "closed";

/** A registration form definition as stored: versioned, one active at a time. */
export interface StoredForm extends FormDefinition {
	status: FormStatus;
	/** Bumped on every save; registrations record the version they answered. */
	version: number;
	createdAt: string;
	updatedAt: string;
}

export type RegistrationStatus = "confirmed" | "declined";

/** One person's answer to the active form, keyed by DID. */
export interface Registration {
	did: string;
	/** Appview-verified handle at the time of the last visitor save. */
	handle: string | null;
	formId: string;
	/** Form version last answered by the registrant. */
	formVersion: number;
	status: RegistrationStatus;
	answers: Answers;
	/** Agreement field name → document version accepted. */
	agreements: Record<string, string>;
	/** When the current agreements were accepted. */
	agreedAt: string | null;
	createdAt: string;
	updatedAt: string;
}

/** One organizer message, with its recipients snapshotted at send time. */
export interface Broadcast {
	channel: Channel;
	/** Empty for DMs, which have no subject line. */
	subject: string;
	body: string;
	/** null when the broadcast went to hand-added people only. */
	audience: Audience | null;
	/** Extras as the organizer entered them. */
	extras: string[];
	/** EmDash user id of the organizer who sent it. */
	sentBy: string;
	createdAt: string;
	recipientCount: number;
	/** The send or retry run holding the broadcast; null when none does. */
	runId: string | null;
	/** Renewed before every send; the lease lapses RUN_LEASE_MS after it. */
	runHeartbeatAt: string | null;
}

export type RecipientStatus = "pending" | "sent" | "failed";

/**
 * One ledger row: what has actually been handed to the transport. Id is
 * `${broadcastId}:${key}`. A retryable failure stays `pending` with its code.
 */
export interface BroadcastRecipient extends Recipient {
	broadcastId: string;
	/** Position in the snapshot; runs go in this order. */
	order: number;
	status: RecipientStatus;
	/** Send attempts so far (see ledger MAX_ATTEMPTS). */
	attempts: number;
	errorCode: string | null;
	detail: string | null;
	messageId: string | null;
	updatedAt: string;
}

/**
 * Who may see a site section. The plugin only stores invited and hidden
 * sections: public ones are ordinary EmDash content on the site side (spec §6).
 */
export type SectionVisibility = "invited" | "hidden";
export type SectionKind = "section" | "update";

/** A site section (in the page flow) or a dated update (in the stream). */
export interface Section {
	title: string;
	/** Markdown. */
	body: string;
	visibility: SectionVisibility;
	kind: SectionKind;
	/** YYYY-MM-DD for updates; null for sections. */
	publishedAt: string | null;
	/** Page order among sections (updates keep theirs but are ordered by date). */
	position: number;
	createdAt: string;
	updatedAt: string;
	/** EmDash user id of the last editor. */
	updatedBy: string;
}

/** Layout data for a private photo. The bytes live in the R2 bucket under the photo id. */
export interface Photo {
	sectionId: string;
	/** Empty until captioned; an uncaptioned photo is shown to Editors only. */
	alt: string;
	width: number;
	height: number;
	contentType: "image/jpeg" | "image/png" | "image/webp";
	position: number;
	createdAt: string;
	/** Sandboxed build only: copied from the Media Library, whose original isn't confirmed deleted yet. Guests don't see it. */
	pending?: boolean;
}

/** Who's coming: one curated card per confirmed registrant, keyed by DID. */
export interface Featured {
	blurb: string;
	shown: boolean;
	position: number;
	updatedAt: string;
}

/** Collect every row of a query, following cursors (page size 100). */
export async function queryAll<T>(
	coll: StorageCollection<T>,
	options: Omit<NonNullable<Parameters<StorageCollection<T>["query"]>[0]>, "limit" | "cursor">,
): Promise<Array<{ id: string; data: T }>> {
	const out: Array<{ id: string; data: T }> = [];
	let cursor: string | undefined;
	do {
		const page = await coll.query({ ...options, limit: 100, ...(cursor ? { cursor } : {}) });
		out.push(...page.items);
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return out;
}
