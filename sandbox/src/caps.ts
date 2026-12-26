/**
 * The most a sandboxed site may hold. Guests' pages read all of it within the
 * 30 calls Cloudflare allows a request (tests/limits.test.ts), so the admin
 * pages refuse to add more.
 */
export const CAPS = { sections: 200, updates: 200, photos: 500, cards: 200 };
