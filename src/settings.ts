import type { SettingField, SettingsAccess } from "emdash";

import type { DmConfig } from "./messaging/bsky-dm.js";

/** Where the DM sender account lives, unless `gatheringPlugin({ dmPds })` says otherwise. */
export const DEFAULT_DM_PDS = "https://bsky.social";

/**
 * Plugin settings (Admin → Plugins → gathering). EmDash generates the form
 * and encrypts `secret` fields with EMDASH_ENCRYPTION_KEY.
 */
export const SETTINGS_SCHEMA = {
	dmHandle: {
		type: "string",
		label: "Bluesky DM sender",
		description: "Handle of the account broadcast DMs come from, e.g. events.example.com.",
	},
	dmAppPassword: {
		type: "secret",
		label: "Bluesky DM app password",
		description: 'An app password for that account, created with "Allow access to your direct messages".',
	},
} satisfies Record<string, SettingField>;

/** The DM sender, or null until both settings are filled in. */
export async function readDmConfig(settings: Pick<SettingsAccess, "get">, pds: string): Promise<DmConfig | null> {
	const handle = (await settings.get<string>("dmHandle"))?.trim().replace(/^@/, "");
	const appPassword = (await settings.get<string>("dmAppPassword"))?.trim();
	return handle && appPassword ? { handle, appPassword, pds } : null;
}

/** Validated origin of the DM sender's PDS (https only). Throws on a bad value. */
export function parsePdsOrigin(value: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`gathering: dmPds must be a URL, got ${JSON.stringify(value)}`);
	}
	if (url.protocol !== "https:") throw new Error("gathering: dmPds must be an https:// URL");
	return url;
}
