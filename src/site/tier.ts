import type { Tier } from "../identity.js";
import type { Photo } from "../storage.js";

/**
 * The one visibility rule (ported from buildtreat's site/tier.ts). Every
 * section, update and photo read goes through `canSee`. Hidden is
 * organizer-only (Editor and above); invited needs an invite or a late
 * pass; public is everyone. The plugin stores no public sections, but the
 * rule stays complete.
 */
export type Visibility = "public" | "invited" | "hidden";

export function canSee(tier: Tier, visibility: Visibility): boolean {
	if (visibility === "public") return true;
	if (visibility === "invited") return tier !== "public";
	return tier === "organizer";
}

/**
 * A photo follows its section, and an uncaptioned photo is organizer-only
 * until it gets alt text. So is one whose import hasn't finished: its original
 * may still be public.
 */
export function canSeePhoto(tier: Tier, sectionVisibility: Visibility, photo: Pick<Photo, "alt" | "pending">): boolean {
	return canSee(tier, sectionVisibility) && ((photo.alt !== "" && !photo.pending) || tier === "organizer");
}

/** What a page renders as: organizers see the invited view; drafts stay in the editor. */
export function pageTier(tier: Tier): "public" | "invited" {
	return tier === "organizer" ? "invited" : tier;
}
