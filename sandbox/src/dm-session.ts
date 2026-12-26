import type { PluginContext } from "emdash/plugin";

import type { DmConfig, DmSession } from "../../src/messaging/bsky-dm.js";

/**
 * The DM account's session, kept between batches: Bluesky limits sign-ins per
 * account, and a big broadcast takes hundreds of batches. The database holds
 * settings' secrets encrypted but not plugin state, so the session is encrypted
 * here, with a key made from the app password. Changing the password in the
 * settings makes a saved session unreadable. It's deleted when the run ends.
 */

const KEY = "state:dmSession";
/**
 * What Bluesky generates: 80 random bits, too many to guess from a leaked
 * database. A password someone chose might be guessed, so with one of those
 * nothing is saved and every batch signs in.
 */
const APP_PASSWORD = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/;
/** bsky.social's access tokens last about two hours. */
const KEEP_MS = 60 * 60 * 1000;

type Kv = PluginContext["kv"];
interface Sealed {
	iv: string;
	data: string;
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function keyFor({ pds, handle, appPassword }: DmConfig) {
	const bytes = new TextEncoder().encode(JSON.stringify(["gathering dm session", pds, handle, appPassword]));
	return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", bytes), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function savedSession(kv: Kv, config: DmConfig, now: Date): Promise<DmSession | null> {
	const sealed = await kv.get<Sealed>(KEY);
	if (!sealed) return null;
	try {
		const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.iv) }, await keyFor(config), fromBase64(sealed.data));
		const { at, session } = JSON.parse(new TextDecoder().decode(plain)) as { at: number; session: DmSession };
		return now.getTime() - at < KEEP_MS ? session : null;
	} catch {
		// Another password's session, or not one at all: sign in again.
		return null;
	}
}

export async function saveSession(kv: Kv, config: DmConfig, session: DmSession, now: Date): Promise<void> {
	if (!APP_PASSWORD.test(config.appPassword)) return;
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const plain = new TextEncoder().encode(JSON.stringify({ at: now.getTime(), session }));
	const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(config), plain));
	await kv.set(KEY, { iv: toBase64(iv), data: toBase64(data) } satisfies Sealed);
}

export const forgetSession = (kv: Kv) => kv.set(KEY, null);
