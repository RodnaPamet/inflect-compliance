/**
 * How the A2A client reports each way the wire can fail, for a message and for
 * a push. What matters is the second half of every answer: a refusal before a
 * socket opened changed nothing at the peer, and anything after it may have
 * arrived, so the caller must not resend on a guess. The common paths are
 * pinned in a2a-client.test.ts.
 */
import {
    A2A_PUSH_TOKEN_HEADER,
    sendA2aMessage,
    sendA2aPushNotification,
} from '@/lib/agentic/a2a/client';
import { A2A_MAX_RESPONSE_BYTES, buildA2aSendBody } from '@/lib/agentic/a2a/protocol';
import type { WireFetch } from '@/lib/mcp/wire-transport';

const URL_OK = 'https://peer.example/a2a';
const body = buildA2aSendBody({ rpcId: 'j1', messageId: 'm1', text: 'go' });

/** A peer that never answers until the client's own deadline aborts the request. */
const neverAnswers: WireFetch = (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted by the client')));
    });

/** A peer whose socket fails outright. */
const socketFails: WireFetch = async () => {
    throw new Error('ECONNRESET');
};

/** A peer that answers JSON headers, then streams a body that never ends until aborted. */
const bodyNeverEnds: WireFetch = async (_url, init) => {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new TextEncoder().encode('{"jsonrpc":'));
            init.signal?.addEventListener('abort', () => controller.error(new Error('aborted by the client')));
        },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
};

/** A peer whose body stream breaks part way, with nobody aborting it. */
const bodyBreaks: WireFetch = async () => {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new TextEncoder().encode('{"jsonrpc":'));
            controller.error(new Error('stream reset'));
        },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
};

describe('sendA2aMessage on a failing wire', () => {
    it('reports a peer that never answered within the deadline as a timeout that may have arrived', async () => {
        await expect(
            sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', timeoutMs: 20, fetchImpl: neverAnswers }),
        ).resolves.toEqual({ ok: false, reason: 'TIMEOUT', mayHaveArrived: true });
    });

    it('reports a socket failure as egress failed, which may have arrived', async () => {
        await expect(sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', fetchImpl: socketFails })).resolves.toEqual({
            ok: false,
            reason: 'EGRESS_FAILED',
            mayHaveArrived: true,
        });
    });

    it('refuses an answer with no content type as not JSON', async () => {
        const noType: WireFetch = async () => new Response(new TextEncoder().encode('{}'), { status: 200 });
        await expect(sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', fetchImpl: noType })).resolves.toEqual({
            ok: false,
            reason: 'NOT_JSON',
            mayHaveArrived: true,
        });
    });

    it('stops reading an answer larger than the cap and says it was too large', async () => {
        const huge = `{"pad":"${'x'.repeat(A2A_MAX_RESPONSE_BYTES)}"}`;
        const tooLarge: WireFetch = async () =>
            new Response(new TextEncoder().encode(huge), { status: 200, headers: { 'content-type': 'application/json' } });
        await expect(sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', fetchImpl: tooLarge })).resolves.toEqual({
            ok: false,
            reason: 'TOO_LARGE',
            mayHaveArrived: true,
        });
    });

    it('reports a body that did not finish within the deadline as a timeout', async () => {
        await expect(
            sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', timeoutMs: 20, fetchImpl: bodyNeverEnds }),
        ).resolves.toEqual({ ok: false, reason: 'TIMEOUT', mayHaveArrived: true });
    });

    it('reports a body stream that broke part way as egress failed', async () => {
        await expect(sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', fetchImpl: bodyBreaks })).resolves.toEqual({
            ok: false,
            reason: 'EGRESS_FAILED',
            mayHaveArrived: true,
        });
    });

    it('refuses a body that is not JSON before anything leaves', async () => {
        const fetchImpl = jest.fn(socketFails);
        await expect(sendA2aMessage({ url: URL_OK, body: 'not json', receiptHeader: 'h', fetchImpl })).resolves.toEqual({
            ok: false,
            reason: 'METHOD_REFUSED',
            mayHaveArrived: false,
        });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('sends the peer-issued credential when there is one, and returns no receipt when the peer sent none', async () => {
        const seen: Headers[] = [];
        const answers: WireFetch = async (_url, init) => {
            seen.push(new Headers(init.headers));
            return new Response('{"jsonrpc":"2.0","id":"j1","result":{}}', {
                status: 200,
                headers: { 'content-type': 'application/json; charset=utf-8' },
            });
        };
        await expect(
            sendA2aMessage({ url: URL_OK, body, receiptHeader: 'h', authorization: 'Bearer peer-issued', fetchImpl: answers }),
        ).resolves.toEqual({ ok: true, body: '{"jsonrpc":"2.0","id":"j1","result":{}}', receiptHeader: null });
        expect(seen[0].get('authorization')).toBe('Bearer peer-issued');
        expect(seen[0].get('accept')).toBe('application/json');
    });
});

describe('sendA2aPushNotification', () => {
    const task = JSON.stringify({ kind: 'task', id: 't1', status: { state: 'completed' } });

    it('delivers a push with the receipt and the peer token, reading only the status', async () => {
        const seen: Headers[] = [];
        const accepts: WireFetch = async (_url, init) => {
            seen.push(new Headers(init.headers));
            return new Response(null, { status: 204 });
        };
        await expect(
            sendA2aPushNotification({ url: URL_OK, body: task, receiptHeader: 'h', token: 'peer-token', fetchImpl: accepts }),
        ).resolves.toEqual({ ok: true });
        expect(seen[0].get(A2A_PUSH_TOKEN_HEADER)).toBe('peer-token');
        expect(seen[0].get('x-inflect-a2a-receipt')).toBe('h');
    });

    it('sends no token header when the peer gave no token', async () => {
        const seen: Headers[] = [];
        const accepts: WireFetch = async (_url, init) => {
            seen.push(new Headers(init.headers));
            return new Response(null, { status: 200 });
        };
        await sendA2aPushNotification({ url: URL_OK, body: task, receiptHeader: 'h', token: null, fetchImpl: accepts });
        expect(seen[0].has(A2A_PUSH_TOKEN_HEADER)).toBe(false);
    });

    it('reports a refusal by the peer as an HTTP error', async () => {
        const refuses: WireFetch = async () => new Response('no', { status: 410 });
        await expect(sendA2aPushNotification({ url: URL_OK, body: task, receiptHeader: 'h', fetchImpl: refuses })).resolves.toEqual({
            ok: false,
            reason: 'HTTP_ERROR',
        });
    });

    it('refuses a push carrying an Inflect credential, or one that is not JSON, before a socket opens', async () => {
        const fetchImpl = jest.fn(socketFails);
        const leaking = JSON.stringify({ kind: 'task', id: 't1', note: 'see iflk_live_abc' });
        await expect(sendA2aPushNotification({ url: URL_OK, body: leaking, receiptHeader: 'h', fetchImpl })).resolves.toEqual({
            ok: false,
            reason: 'SECRET_IN_BODY',
        });
        await expect(sendA2aPushNotification({ url: URL_OK, body: '{', receiptHeader: 'h', fetchImpl })).resolves.toEqual({
            ok: false,
            reason: 'SECRET_IN_BODY',
        });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('refuses a plaintext push URL before the seam is called', async () => {
        const fetchImpl = jest.fn(socketFails);
        await expect(
            sendA2aPushNotification({ url: 'http://peer.example/push', body: task, receiptHeader: 'h', fetchImpl }),
        ).resolves.toEqual({ ok: false, reason: 'SCHEME_REFUSED' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('reports a socket failure as egress failed', async () => {
        await expect(sendA2aPushNotification({ url: URL_OK, body: task, receiptHeader: 'h', fetchImpl: socketFails })).resolves.toEqual({
            ok: false,
            reason: 'EGRESS_FAILED',
        });
    });

    it('reports a push the peer never answered as a timeout', async () => {
        jest.useFakeTimers();
        try {
            const pending = sendA2aPushNotification({ url: URL_OK, body: task, receiptHeader: 'h', fetchImpl: neverAnswers });
            await jest.advanceTimersByTimeAsync(10_001);
            await expect(pending).resolves.toEqual({ ok: false, reason: 'TIMEOUT' });
        } finally {
            jest.useRealTimers();
        }
    });
});
