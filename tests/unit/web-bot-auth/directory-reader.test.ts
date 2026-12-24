/**
 * Reading a stranger's key directory (Web Bot Auth Phase 3).
 *
 * The URL comes from whoever sent a request to a public page, so the subject
 * here is what an anonymous caller can make this process do: how many
 * fetches, for how long, of how many bytes, to where, and what it can make us
 * forget. `fetchImpl` stands in for the network except in the first block,
 * where the egress guard itself is what is under test.
 */
const mockLookup = jest.fn<Promise<{ address: string; family: number }[]>, [string]>();
jest.mock('node:dns', () => ({ promises: { lookup: (host: string) => mockLookup(host) } }));
const mockUndiciFetch = jest.fn();
jest.mock('undici', () => ({ Agent: class {}, fetch: (...args: unknown[]) => mockUndiciFetch(...args) }));

import { DIRECTORY_MEDIA_TYPE, DIRECTORY_PATH } from '@/lib/web-bot-auth/directory';
import {
    createKeyDirectories,
    DIRECTORY_MAX_BYTES,
    DIRECTORY_MAX_KEYS,
    DIRECTORY_MISS_REFETCH_MS,
    DIRECTORY_NEGATIVE_TTL_MS,
    DIRECTORY_TTL_MS,
    directoryUrlFrom,
    fetchKeyDirectory,
    MAX_CACHED_DIRECTORIES,
    MAX_FETCHES_PER_MINUTE,
    MAX_WAITING_FETCHES,
    parseKeyDirectory,
} from '@/lib/web-bot-auth/directory-reader';
import { webBotAuthKeyFromSeed, type WebBotAuthKey } from '@/lib/web-bot-auth/key';

const keyFor = (byte: string) => webBotAuthKeyFromSeed(byte.repeat(32)) as WebBotAuthKey;
const KEY_A = keyFor('a1');
const KEY_B = keyFor('b2');
const jwks = (...keys: WebBotAuthKey[]) => JSON.stringify({ keys: keys.map((k) => k.publicJwk) });
const answer = (body: BodyInit | null, init: ResponseInit = {}) =>
    new Response(body, { status: 200, headers: { 'content-type': DIRECTORY_MEDIA_TYPE }, ...init });
const urlOf = (host: string) => `https://${host}${DIRECTORY_PATH}`;
const AGENT = urlOf('agent.example');

describe('which directory a value names', () => {
    it('an https origin, or the well-known path on it, is one URL', () => {
        const expected = { url: AGENT, origin: 'https://agent.example' };
        for (const value of ['https://agent.example', 'https://AGENT.example/', AGENT, 'https://agent.example:443']) {
            expect(directoryUrlFrom(value)).toEqual(expected);
        }
    });

    it.each([
        'http://agent.example',
        'agent.example',
        'https://agent.example/some/path',
        'https://agent.example/?q=1',
        'https://agent.example/#f',
        'https://agent.example:8443',
        'https://u:p@agent.example',
        'https://agent.example.',
        'https://localhost',
        'https://redis',
        'https://127.0.0.1',
        'https://10.1.2.3',
        'https://169.254.169.254',
        'https://2130706433',
        'https://[::1]',
        'https://metadata.google.internal',
        'https://db.internal',
        'https://printer.local',
        'data:application/json,{}',
        '',
    ])('%s names none', (value) => {
        expect(directoryUrlFrom(value)).toBeNull();
    });
});

describe('the egress guard stands in front of every read', () => {
    beforeEach(() => {
        mockLookup.mockReset();
        mockUndiciFetch.mockReset();
    });

    it('a public name that resolves to a private address is refused before any request leaves', async () => {
        for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254', 'fd00::1']) {
            mockLookup.mockResolvedValue([{ address, family: address.includes(':') ? 6 : 4 }]);
            expect(await fetchKeyDirectory(AGENT)).toEqual({ ok: false, reason: 'refused' });
        }
        expect(mockLookup).toHaveBeenCalledTimes(4);
        expect(mockUndiciFetch).not.toHaveBeenCalled();
    });

    // The allowlist is for a destination an administrator configured. Nobody
    // configured the host an anonymous request names.
    it('so is one inside the network a self-hosted deployment opened for its own integrations', async () => {
        const { resetEgressAllowlistCacheForTests } = await import('@/lib/security/egress-allowlist');
        const before = process.env.EGRESS_PRIVATE_CIDR_ALLOWLIST;
        process.env.EGRESS_PRIVATE_CIDR_ALLOWLIST = '10.0.0.0/8';
        resetEgressAllowlistCacheForTests();
        try {
            mockLookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
            const { safeFetch } = await import('@/app-layer/automation/webhook-safety');
            mockUndiciFetch.mockResolvedValue(answer(jwks(KEY_A)));
            expect((await safeFetch(AGENT)).status).toBe(200); // the control: the allowlist IS open here
            mockUndiciFetch.mockClear();
            expect(await fetchKeyDirectory(AGENT)).toEqual({ ok: false, reason: 'refused' });
            expect(mockUndiciFetch).not.toHaveBeenCalled();
            expect(directoryUrlFrom('https://db.internal')).toBeNull();
        } finally {
            if (before === undefined) delete process.env.EGRESS_PRIVATE_CIDR_ALLOWLIST;
            else process.env.EGRESS_PRIVATE_CIDR_ALLOWLIST = before;
            resetEgressAllowlistCacheForTests();
        }
    });

    it('a redirect is not followed', async () => {
        mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
        mockUndiciFetch.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://10.0.0.5/' } }));
        expect(await fetchKeyDirectory(AGENT)).toEqual({ ok: false, reason: 'refused' });
        expect(mockUndiciFetch).toHaveBeenCalledTimes(1);
        expect(mockUndiciFetch.mock.calls[0][1]).toMatchObject({ redirect: 'manual', method: 'GET' });
    });
});

describe('one read', () => {
    const read = (res: () => Response | Promise<Response>, timeoutMs?: number) =>
        fetchKeyDirectory(AGENT, { fetchImpl: async () => res(), timeoutMs });

    it('indexes Ed25519 keys by the thumbprint it computes, ignoring `kid`', async () => {
        const body = JSON.stringify({ keys: [{ ...KEY_A.publicJwk, kid: KEY_B.keyid, use: 'sig' }] });
        const result = await read(() => answer(body, { headers: { 'content-type': `${DIRECTORY_MEDIA_TYPE}; charset=utf-8` } }));
        if (!result.ok) throw new Error(result.reason);
        expect([...result.keys.keys()]).toEqual([KEY_A.keyid]);
    });

    it('skips other key types, a private half and a non-canonical point, and keeps the rest', () => {
        const spelled = `${KEY_A.publicJwk.x.slice(0, -1)}${KEY_A.publicJwk.x.endsWith('A') ? 'B' : `${String.fromCharCode(KEY_A.publicJwk.x.charCodeAt(42) + 1)}`}`;
        const body = JSON.stringify({
            keys: [
                { kty: 'RSA', n: 'AQAB', e: 'AQAB' },
                { ...KEY_A.publicJwk, d: 'x' },
                { ...KEY_A.publicJwk, x: spelled },
                { ...KEY_A.publicJwk, x: 'short' },
                KEY_B.publicJwk,
            ],
        });
        expect([...(parseKeyDirectory(body) ?? new Map()).keys()]).toEqual([KEY_B.keyid]);
    });

    it('an empty key list is an ANSWER: that is how an operator withdraws every key', async () => {
        const result = await read(() => answer('{"keys":[]}'));
        expect(result.ok && result.keys.size).toBe(0);
    });

    it.each([
        ['wrong_media_type', () => answer(jwks(KEY_A), { headers: { 'content-type': 'application/json' } })],
        ['malformed', () => answer('<html>')],
        ['malformed', () => answer('null')],
        ['malformed', () => answer('{"keys":{}}')],
        ['malformed', () => answer('{"keys":[1]}')],
        ['malformed', () => answer(JSON.stringify({ keys: Array.from({ length: DIRECTORY_MAX_KEYS + 1 }, () => KEY_A.publicJwk) }))],
        ['too_large', () => answer('{}', { headers: { 'content-type': DIRECTORY_MEDIA_TYPE, 'content-length': String(DIRECTORY_MAX_BYTES + 1) } })],
        ['unreachable', () => Promise.reject(new TypeError('fetch failed'))],
    ])('fails as %s, and says no more', async (reason, res) => {
        expect(await read(res)).toEqual({ ok: false, reason });
    });

    it.each([404, 503, 204])('fails as http_error on a %i, with the status and nothing else', async (status) => {
        const body = status === 204 ? null : 'nope';
        expect(await read(() => answer(body, { status, headers: {} }))).toEqual({ ok: false, reason: 'http_error', status });
    });

    it('stops reading an undeclared body at the cap', async () => {
        const CHUNK = 16_000;
        let pulled = 0;
        const endless = new ReadableStream<Uint8Array>({
            pull(c) {
                pulled += CHUNK;
                c.enqueue(new Uint8Array(CHUNK).fill(32));
            },
        });
        expect(await read(() => answer(endless))).toEqual({ ok: false, reason: 'too_large' });
        expect(pulled).toBeLessThanOrEqual(DIRECTORY_MAX_BYTES + 3 * CHUNK);
    });

    it('gives up at the deadline, whether the headers or the body never come', async () => {
        const never = new Promise<Response>(() => undefined);
        expect(await read(() => never, 20)).toEqual({ ok: false, reason: 'timeout' });
        const silent = new ReadableStream<Uint8Array>({ start: () => undefined });
        expect(await read(() => answer(silent), 20)).toEqual({ ok: false, reason: 'timeout' });
    });
});

describe('the cached reader', () => {
    /** A network where each host answers what `serve` says, and every fetch is counted. */
    function network(serve: (host: string) => Response | Promise<Response>) {
        const fetched: string[] = [];
        let now = 1_000_000;
        const directories = createKeyDirectories({
            now: () => now,
            timeoutMs: 200,
            fetchImpl: async (url) => {
                const { hostname } = new URL(url);
                fetched.push(hostname);
                return serve(hostname);
            },
        });
        return {
            fetched,
            read: (host: string, keyid = KEY_A.keyid) => directories.read(urlOf(host), { keyid }),
            pass: (ms: number) => {
                now += ms;
            },
        };
    }

    it('reads a directory once until its TTL, then again', async () => {
        const net = network(() => answer(jwks(KEY_A)));
        for (let i = 0; i < 3; i += 1) expect(await net.read('a.example')).toMatchObject({ ok: true, stale: false });
        net.pass(DIRECTORY_TTL_MS - 1);
        await net.read('a.example');
        expect(net.fetched).toHaveLength(1);
        net.pass(1);
        await net.read('a.example');
        expect(net.fetched).toHaveLength(2);
    });

    it('a key the copy lacks is looked for again, but not on every request', async () => {
        let body = jwks(KEY_A);
        const net = network(() => answer(body));
        await net.read('a.example');
        body = jwks(KEY_A, KEY_B); // the operator rotates
        for (let i = 0; i < 10; i += 1) await net.read('a.example', KEY_B.keyid);
        expect(net.fetched).toHaveLength(1);
        net.pass(DIRECTORY_MISS_REFETCH_MS);
        const again = await net.read('a.example', KEY_B.keyid);
        expect(again.ok && again.keys.has(KEY_B.keyid)).toBe(true);
        expect(net.fetched).toHaveLength(2);
    });

    it('a failed refresh keeps the copy, however often it fails (D-L1-14)', async () => {
        let up = true;
        const net = network(() => (up ? answer(jwks(KEY_A)) : answer('down', { status: 503 })));
        await net.read('a.example');
        up = false;
        for (let hour = 0; hour < 5; hour += 1) {
            net.pass(DIRECTORY_TTL_MS);
            const read = await net.read('a.example');
            expect(read).toMatchObject({ ok: true, stale: true });
            expect(read.ok && read.keys.has(KEY_A.keyid)).toBe(true);
        }
        expect(net.fetched).toHaveLength(6);
    });

    it('a directory that answers WITHOUT a key takes it away', async () => {
        let body = jwks(KEY_A);
        const net = network(() => answer(body));
        await net.read('a.example');
        body = '{"keys":[]}';
        net.pass(DIRECTORY_TTL_MS);
        const read = await net.read('a.example');
        expect(read.ok && read.keys.size).toBe(0);
    });

    it('remembers a failure, so a dead host costs one fetch and not one per request', async () => {
        const net = network(() => answer('', { status: 500 }));
        for (let i = 0; i < 20; i += 1) expect(await net.read('dead.example')).toEqual({ ok: false, reason: 'http_error' });
        expect(net.fetched).toHaveLength(1);
        net.pass(DIRECTORY_NEGATIVE_TTL_MS);
        await net.read('dead.example');
        expect(net.fetched).toHaveLength(2);
    });

    it('concurrent requests naming one directory share one fetch', async () => {
        const net = network(() => answer(jwks(KEY_A)));
        const reads = await Promise.all(Array.from({ length: 50 }, () => net.read('a.example')));
        expect(reads.every((r) => r.ok)).toBe(true);
        expect(net.fetched).toEqual(['a.example']);
    });

    it('a caller naming a new host every time gets one fetch at a time and a short queue', async () => {
        let running = 0;
        let most = 0;
        const net = network(async () => {
            running += 1;
            most = Math.max(most, running);
            await new Promise((r) => setTimeout(r, 2));
            running -= 1;
            return answer(jwks(KEY_A));
        });
        const reads = await Promise.all(Array.from({ length: 200 }, (_, i) => net.read(`h${i}.example`)));
        expect(most).toBe(1);
        expect(net.fetched).toHaveLength(1 + MAX_WAITING_FETCHES);
        expect(reads.filter((r) => !r.ok && r.reason === 'busy')).toHaveLength(200 - 1 - MAX_WAITING_FETCHES);
    });

    it('and a budget per minute for the whole process', async () => {
        const net = network(() => answer(jwks(KEY_A)));
        for (let i = 0; i < MAX_FETCHES_PER_MINUTE + 5; i += 1) await net.read(`h${i}.example`);
        expect(net.fetched).toHaveLength(MAX_FETCHES_PER_MINUTE);
        expect(await net.read('late.example')).toEqual({ ok: false, reason: 'budget' });
        expect(await net.read('h0.example')).toMatchObject({ ok: true }); // a copy still answers
        net.pass(60_000);
        expect(await net.read('late.example')).toMatchObject({ ok: true });
    });

    it('our own bounds are not remembered against the directory', async () => {
        const net = network(() => answer(jwks(KEY_A)));
        const first = Array.from({ length: 1 + MAX_WAITING_FETCHES }, (_, i) => net.read(`h${i}.example`));
        expect(await net.read('good.example')).toEqual({ ok: false, reason: 'busy' });
        await Promise.all(first);
        expect(await net.read('good.example')).toMatchObject({ ok: true });
    });

    it('holds a fixed number of directories, dropping the one used longest ago', async () => {
        const net = network(() => answer(jwks(KEY_A)));
        const readAll = async (from: number, to: number) => {
            for (let i = from; i < to; i += 1) {
                if (i % MAX_FETCHES_PER_MINUTE === 0) net.pass(60_000);
                await net.read(`h${i}.example`);
            }
        };
        await readAll(0, MAX_CACHED_DIRECTORIES);
        await net.read('h0.example'); // used again, so h1 is now the oldest
        net.pass(60_000);
        await net.read('one-more.example');
        const before = net.fetched.length;
        await net.read('h0.example');
        expect(net.fetched).toHaveLength(before);
        await net.read('h1.example');
        expect(net.fetched).toHaveLength(before + 1);
    });

    // A DNS lookup ignores the abort signal and keeps its resolver thread. If
    // the slot were freed at the deadline, a caller could stack such lookups.
    it('a transfer that outlives its deadline keeps the slot until it lets go', async () => {
        let letGo: (r: Response) => void = () => undefined;
        const net = network((host) => (host === 'stuck.example' ? new Promise<Response>((r) => (letGo = r)) : answer(jwks(KEY_A))));
        expect(await net.read('stuck.example')).toEqual({ ok: false, reason: 'timeout' });
        const next = net.read('next.example');
        await new Promise((r) => setTimeout(r, 20));
        expect(net.fetched).toEqual(['stuck.example']);
        letGo(answer(jwks(KEY_A)));
        expect(await next).toMatchObject({ ok: true });
        expect(net.fetched).toEqual(['stuck.example', 'next.example']);
    });
});
