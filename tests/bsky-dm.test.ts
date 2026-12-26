import { describe, expect, it, vi } from 'vitest';
import {
	DM_MAX_GRAPHEMES,
	createDmSession,
	graphemeCount,
	linkFacets,
	resolveHandle,
	sendDm,
	type DmConfig,
	type DmSession
} from '../src/messaging/bsky-dm.js';

const ENV: DmConfig = { handle: 'buildersretre.at', appPassword: 'abcd-efgh-ijkl-mnop', pds: 'https://bsky.social' };
/** ctx.http stand-in around a vi.fn. */
const h = (fn: unknown) => ({ fetch: fn as (url: string, init?: RequestInit) => Promise<Response> });
const SESSION: DmSession = { pds: 'https://bsky.social', did: 'did:plc:sender', accessJwt: 'jwt' };

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type Call = [string, RequestInit];
const calls = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls as unknown as Call[];

describe('createDmSession', () => {
	it('refuses without calling fetch when unconfigured or without network access', async () => {
		const fetchFn = vi.fn();
		expect(await createDmSession(h(fetchFn), { ...ENV, appPassword: '' })).toEqual({ ok: false, code: 'NOT_CONFIGURED' });
		expect(await createDmSession(undefined, ENV)).toEqual({ ok: false, code: 'NOT_CONFIGURED' });
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it('posts identifier + password to the configured PDS and keeps the access token', async () => {
		const fetchFn = vi.fn(async () => jsonResponse(200, { did: 'did:plc:sender', handle: 'buildersretre.at', accessJwt: 'jwt', refreshJwt: 'r' }));
		const res = await createDmSession(h(fetchFn), { ...ENV, pds: 'https://pds.example/' });
		expect(res).toEqual({ ok: true, session: { pds: 'https://pds.example', did: 'did:plc:sender', accessJwt: 'jwt' } });
		const [url, init] = calls(fetchFn)[0]!;
		expect(url).toBe('https://pds.example/xrpc/com.atproto.server.createSession');
		expect(JSON.parse(init.body as string)).toEqual({ identifier: 'buildersretre.at', password: 'abcd-efgh-ijkl-mnop' });
	});

	it('surfaces the XRPC error name', async () => {
		const fetchFn = vi.fn(async () => jsonResponse(401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' }));
		const res = await createDmSession(h(fetchFn), ENV);
		expect(res).toEqual({ ok: false, code: 'AuthenticationRequired', detail: 'Invalid identifier or password' });
		expect(calls(fetchFn)[0]![0]).toBe('https://bsky.social/xrpc/com.atproto.server.createSession');
	});

	it('reports a network failure as NETWORK', async () => {
		const fetchFn = vi.fn(async () => {
			throw new TypeError('fetch failed');
		});
		const res = await createDmSession(h(fetchFn), ENV);
		expect(res).toMatchObject({ ok: false, code: 'NETWORK' });
	});
});

describe('resolveHandle', () => {
	it('returns the DID for a handle, tolerating a leading @', async () => {
		const fetchFn = vi.fn(async () => jsonResponse(200, { did: 'did:plc:target' }));
		expect(await resolveHandle(h(fetchFn), SESSION, '@Someone.bsky.social')).toEqual({ ok: true, did: 'did:plc:target' });
		expect(calls(fetchFn)[0]![0]).toBe('https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=someone.bsky.social');
	});

	it('a handle that does not resolve is a hard failure', async () => {
		const fetchFn = vi.fn(async () => jsonResponse(400, { error: 'InvalidRequest', message: 'Unable to resolve handle' }));
		expect(await resolveHandle(h(fetchFn), SESSION, 'nobody.example')).toEqual({
			ok: false,
			code: 'UNRESOLVED_HANDLE',
			retryable: false,
			detail: 'Unable to resolve handle'
		});
	});

	it('PDS trouble is retryable, not "unresolved"', async () => {
		const down = await resolveHandle(h(vi.fn(async () => new Response('x', { status: 503 }))), SESSION, 'a.test');
		expect(down).toMatchObject({ ok: false, code: 'HTTP_503', retryable: true });
		const limited = await resolveHandle(h(vi.fn(async () => jsonResponse(429, { error: 'RateLimitExceeded' }))), SESSION, 'a.test');
		expect(limited).toMatchObject({ ok: false, code: 'RateLimitExceeded', retryable: true });
		const expired = await resolveHandle(h(vi.fn(async () => jsonResponse(400, { error: 'ExpiredToken' }))), SESSION, 'a.test');
		expect(expired).toMatchObject({ ok: false, code: 'ExpiredToken', retryable: true });
		const net = await resolveHandle(
			h(
				vi.fn(async () => {
					throw new Error('boom');
				})
			),
			SESSION,
			'a.test'
		);
		expect(net).toMatchObject({ ok: false, code: 'NETWORK', retryable: true });
	});
});

describe('sendDm', () => {
	it('opens the convo through the chat proxy, then sends the message with link facets', async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse(200, { convo: { id: 'convo1' } }))
			.mockResolvedValueOnce(jsonResponse(200, { id: 'msg1', rev: 'a', text: 'x', sender: { did: 'did:plc:sender' }, sentAt: 'now' }));
		const res = await sendDm(h(fetchFn), SESSION, 'did:plc:target', 'Register at buildersretre.at/register please');
		expect(res).toEqual({ ok: true, messageId: 'msg1' });

		const [convoUrl, convoInit] = calls(fetchFn)[0]!;
		expect(convoUrl).toBe('https://bsky.social/xrpc/chat.bsky.convo.getConvoForMembers?members=did%3Aplc%3Atarget');
		const convoHeaders = convoInit.headers as Record<string, string>;
		expect(convoHeaders['atproto-proxy']).toBe('did:web:api.bsky.chat#bsky_chat');
		expect(convoHeaders.Authorization).toBe('Bearer jwt');

		const [sendUrl, sendInit] = calls(fetchFn)[1]!;
		expect(sendUrl).toBe('https://bsky.social/xrpc/chat.bsky.convo.sendMessage');
		expect(sendInit.method).toBe('POST');
		expect((sendInit.headers as Record<string, string>)['atproto-proxy']).toBe('did:web:api.bsky.chat#bsky_chat');
		expect(JSON.parse(sendInit.body as string)).toEqual({
			convoId: 'convo1',
			message: {
				text: 'Register at buildersretre.at/register please',
				facets: [
					{
						index: { byteStart: 12, byteEnd: 37 },
						features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://buildersretre.at/register' }]
					}
				]
			}
		});
	});

	it('omits facets when the text has no links', async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse(200, { convo: { id: 'c' } }))
			.mockResolvedValueOnce(jsonResponse(200, { id: 'm' }));
		await sendDm(h(fetchFn), SESSION, 'did:plc:t', 'hello there');
		expect(JSON.parse(calls(fetchFn)[1]![1].body as string)).toEqual({ convoId: 'c', message: { text: 'hello there' } });
	});

	it('maps recipient-side refusals to a hard failure and skips the send', async () => {
		for (const name of ['MessagesDisabled', 'NotFollowedBySender', 'BlockedActor', 'BlockedSubject', 'RecipientNotFound', 'AccountSuspended']) {
			const fetchFn = vi.fn(async () => jsonResponse(400, { error: name, message: 'nope' }));
			const res = await sendDm(h(fetchFn), SESSION, 'did:plc:t', 'hi');
			expect(res).toEqual({ ok: false, code: name, retryable: false, detail: 'nope' });
			expect(fetchFn).toHaveBeenCalledTimes(1);
		}
	});

	it('treats rate limits, server errors, expired auth, and network failures as retryable', async () => {
		const limited = await sendDm(h(vi.fn(async () => jsonResponse(429, { error: 'RateLimitExceeded' }))), SESSION, 'did:plc:t', 'hi');
		expect(limited).toMatchObject({ ok: false, code: 'RateLimitExceeded', retryable: true });

		const down = await sendDm(h(vi.fn(async () => new Response('bad gateway', { status: 502 }))), SESSION, 'did:plc:t', 'hi');
		expect(down).toMatchObject({ ok: false, code: 'HTTP_502', retryable: true });

		const expired = await sendDm(h(vi.fn(async () => jsonResponse(401, { error: 'ExpiredToken' }))), SESSION, 'did:plc:t', 'hi');
		expect(expired).toMatchObject({ ok: false, code: 'ExpiredToken', retryable: true });

		// PDSes answer a bad access token with 400, not 401.
		for (const error of ['ExpiredToken', 'InvalidToken', 'AuthRequired', 'AuthenticationRequired']) {
			const res = await sendDm(h(vi.fn(async () => jsonResponse(400, { error }))), SESSION, 'did:plc:t', 'hi');
			expect(res).toMatchObject({ ok: false, code: error, retryable: true });
		}

		const net = await sendDm(
			h(
				vi.fn(async () => {
					throw new Error('boom');
				})
			),
			SESSION,
			'did:plc:t',
			'hi'
		);
		expect(net).toMatchObject({ ok: false, code: 'NETWORK', retryable: true });
	});

	it('a 2xx from sendMessage counts as sent even without a readable id (no resend)', async () => {
		for (const reply of [new Response('not json', { status: 200 }), jsonResponse(200, {})]) {
			const fetchFn = vi.fn().mockResolvedValueOnce(jsonResponse(200, { convo: { id: 'c' } })).mockResolvedValueOnce(reply);
			expect(await sendDm(h(fetchFn), SESSION, 'did:plc:t', 'hi')).toEqual({ ok: true, messageId: null });
		}
		// Nothing was posted yet when getConvoForMembers answers badly: still retryable.
		const convo = vi.fn().mockResolvedValueOnce(new Response('not json', { status: 200 }));
		expect(await sendDm(h(convo), SESSION, 'did:plc:t', 'hi')).toMatchObject({ ok: false, code: 'BAD_RESPONSE', retryable: true });
	});

	it('says when a failed send may have been delivered, and only then', async () => {
		const convo = () => jsonResponse(200, { convo: { id: 'c' } });
		const sendWith = (send: () => Promise<Response>) => sendDm(h(vi.fn().mockResolvedValueOnce(convo()).mockImplementationOnce(send)), SESSION, 'did:plc:t', 'hi');
		expect(await sendWith(async () => new Response('timeout', { status: 504 }))).toMatchObject({ ok: false, retryable: true, maybeSent: true });
		expect(await sendWith(async () => { throw new Error('reset'); })).toMatchObject({ code: 'NETWORK', maybeSent: true });
		expect(await sendWith(async () => jsonResponse(429, { error: 'RateLimitExceeded' }))).not.toHaveProperty('maybeSent');
		// Nothing goes out before the convo is open.
		expect(await sendDm(h(vi.fn(async () => new Response('x', { status: 503 }))), SESSION, 'did:plc:t', 'hi')).not.toHaveProperty('maybeSent');
	});

	it('fails hard when sendMessage rejects the convo', async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse(200, { convo: { id: 'c' } }))
			.mockResolvedValueOnce(jsonResponse(400, { error: 'ConvoLocked', message: 'locked' }));
		expect(await sendDm(h(fetchFn), SESSION, 'did:plc:t', 'hi')).toEqual({
			ok: false,
			code: 'ConvoLocked',
			retryable: false,
			detail: 'locked'
		});
	});
});

describe('linkFacets', () => {
	it('finds http(s) URLs and bare domains, trimming trailing punctuation', () => {
		expect(linkFacets('See https://example.com/a?b=1, and buildersretre.at.')).toEqual([
			{ index: { byteStart: 4, byteEnd: 29 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/a?b=1' }] },
			{ index: { byteStart: 35, byteEnd: 51 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://buildersretre.at' }] }
		]);
	});

	it('uses UTF-8 byte offsets, not code units', () => {
		const [facet] = linkFacets('héllo buildersretre.at');
		expect(facet!.index).toEqual({ byteStart: 7, byteEnd: 23 });
	});

	it('ignores email addresses, version numbers, and unknown TLDs', () => {
		expect(linkFacets('mail bryan@example.com or v1.2.3 or foo.notatld')).toEqual([]);
	});

	it('keeps a balanced closing paren but drops an unbalanced one', () => {
		expect(linkFacets('(see example.com/a_(b))').map((f) => f.features[0]!.uri)).toEqual(['https://example.com/a_(b)']);
		expect(linkFacets('(see example.com/a)').map((f) => f.features[0]!.uri)).toEqual(['https://example.com/a']);
	});
});

describe('graphemeCount', () => {
	it('counts user-perceived characters against the 1000 cap', () => {
		expect(DM_MAX_GRAPHEMES).toBe(1000);
		expect(graphemeCount('abc')).toBe(3);
		expect(graphemeCount('👩‍👩‍👧‍👦 ok')).toBe(4);
	});
});
