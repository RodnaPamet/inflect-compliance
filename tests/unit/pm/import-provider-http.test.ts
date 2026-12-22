/**
 * The import's one HTTP module (Islestone module A39c; Islestone's
 * `tests/unit/import/provider-http.test.ts`, sub-phase 5.5b, same licensor). These
 * run the REAL `safeFetch` with DNS stubbed and undici's transport replaced, so the
 * guard itself is what refuses:
 *
 *   - only a Jira Cloud site, Atlassian's gateway under a cloud id, and the media
 *     origin as one redirect hop are reachable;
 *   - a site's name that resolves to a private address, or to a public and a
 *     private one (rebinding), is refused before any byte is sent;
 *   - an attachment follows exactly one redirect, only to the media origin, without
 *     the source's credential; a second redirect or another host is refused, and a
 *     body past the bound is refused with its file removed;
 *   - a refused credential, a throttle and a server error are classified;
 *   - Linear is one address for its answers and one host for its files, whose size
 *     is asked by a file's first byte and which redirect nowhere (A40a).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type * as ProviderModule from '@/app-layer/integrations/providers/pm-import/provider-http';
import type * as ErrorsModule from '@/app-layer/integrations/http-resilience';

type Provider = typeof ProviderModule;
type Errors = typeof ErrorsModule;

const SITE = 'https://alpine-test.atlassian.net';
const CLOUD = '9e1c1f6a-6ab1-4ce5-9b8c-6a4d2b3c1d00';
const MEDIA = 'https://api.media.atlassian.com';

let transport: (url: string, init: RequestInit) => Promise<Response>;
let sent: Array<{ url: string; headers: Headers }>;
let addresses: Array<{ address: string; family: number }>;

async function load(): Promise<{ http: Provider; errors: Errors }> {
    jest.resetModules();
    jest.doMock('node:dns', () => ({ promises: { lookup: jest.fn(async () => addresses) } }));
    jest.doMock('undici', () => ({
        ...jest.requireActual('undici'),
        fetch: async (url: unknown, init: RequestInit) => {
            sent.push({ url: String(url), headers: new Headers(init.headers) });
            return transport(String(url), init);
        },
    }));
    return { http: await import('@/app-layer/integrations/providers/pm-import/provider-http'), errors: await import('@/app-layer/integrations/http-resilience') };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
    sent = [];
    addresses = [{ address: '104.192.141.1', family: 4 }];
    transport = async () => json({ ok: true });
});

afterAll(() => {
    jest.dontMock('node:dns');
    jest.dontMock('undici');
});

describe('importOriginOf: the hosts an import may reach', () => {
    it('a Jira Cloud site, the gateway under a cloud id, the media origin; nothing else', async () => {
        const { http } = await load();
        expect(http.importOriginOf(`${SITE}/rest/api/3/myself`)).toBe('site');
        expect(http.importOriginOf(`https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/myself`)).toBe('gateway');
        expect(http.importOriginOf(`${MEDIA}/file/1/binary`)).toBe('media');
        for (const url of [
            'http://alpine-test.atlassian.net/rest',
            'https://alpine-test.atlassian.net:8443/rest',
            'https://user:pw@alpine-test.atlassian.net/rest',
            'https://evil.test/rest',
            'https://atlassian.net/rest',
            'https://a.b.atlassian.net/rest',
            'https://alpine-test.atlassian.net.evil.test/rest',
            'https://api.atlassian.com/rest/api/3/myself',
            'https://api.atlassian.com/ex/confluence/x/',
            'https://169.254.169.254/latest/meta-data/',
            'not a url',
        ]) {
            expect([url, http.importOriginOf(url)]).toEqual([url, null]);
        }
    });

    it('a JSON request never goes to another host or to the media origin, and nothing is sent', async () => {
        const { http } = await load();
        await expect(http.importRequest('https://evil.test/rest', { method: 'GET' })).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
        await expect(http.importRequest(`${MEDIA}/file/1`, { method: 'GET' })).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
        expect(sent).toEqual([]);
    });
});

describe('safeFetch refuses a private address and DNS rebinding for a site', () => {
    it.each([
        ['loopback', [{ address: '127.0.0.1', family: 4 }]],
        ['private', [{ address: '10.0.0.5', family: 4 }]],
        ['metadata', [{ address: '169.254.169.254', family: 4 }]],
        ['rebinding: one public, one private', [{ address: '104.192.141.1', family: 4 }, { address: '192.168.1.10', family: 4 }]],
        ['IPv6 loopback', [{ address: '::1', family: 6 }]],
    ])('%s: refused HOST_NOT_ALLOWED before any byte is sent', async (_name, answer) => {
        addresses = answer;
        const { http } = await load();
        await expect(http.importRequest(`${SITE}/rest/api/3/myself`, { method: 'GET' })).rejects.toMatchObject({ name: 'ImportEgressRefusedError', code: 'HOST_NOT_ALLOWED' });
        expect(sent).toEqual([]);
    });
});

describe('importRequest: classification', () => {
    it('reads the JSON answer and sends the credential to the site', async () => {
        const { http } = await load();
        transport = async () => json({ accountId: 'x' });
        const res = await http.importRequest(`${SITE}/rest/api/3/myself`, { method: 'GET', headers: { Authorization: 'Basic abc' } });
        expect(res.json).toEqual({ accountId: 'x' });
        expect(sent[0]!.headers.get('authorization')).toBe('Basic abc');
    });

    it('401, 403 and Jira login refusals are IntegrationAuthError; 429 carries Retry-After; others the status only', async () => {
        const { http, errors } = await load();
        transport = async () => json({}, 401);
        const refused = await http.importRequest(`${SITE}/rest/api/3/issue/ALP-7?jql=secret`, { method: 'GET' }).catch((e: unknown) => e as Error);
        expect(refused).toBeInstanceOf(errors.IntegrationAuthError);
        // Platform's error names an address: the site's, never the path.
        expect((refused as Error).message).toContain(SITE);
        expect((refused as Error).message).not.toMatch(/ALP-7|secret/);
        transport = async () => json({}, 200, { 'x-seraph-loginreason': 'AUTHENTICATED_FAILED' });
        await expect(http.importRequest(`${SITE}/x`, { method: 'GET' })).rejects.toBeInstanceOf(errors.IntegrationAuthError);
        transport = async () => json({}, 429, { 'retry-after': '12' });
        await expect(http.importRequest(`${SITE}/x`, { method: 'GET' })).rejects.toMatchObject({ retryAfterMs: 12_000, lastStatus: 429 });
        transport = async () => json({ secret: 'body text' }, 502);
        const err = await http.importRequest(`${SITE}/x`, { method: 'GET' }).catch((e: unknown) => e as Error);
        expect(err).toMatchObject({ name: 'ImportSourceHttpError', status: 502 });
        expect((err as Error).message).not.toContain('body text');
        transport = async () => {
            throw new TypeError('socket hang up');
        };
        await expect(http.importRequest(`${SITE}/x`, { method: 'GET' })).rejects.toMatchObject({ name: 'ImportSourceUnreachableError' });
    });

    it('a redirect on a JSON request is refused', async () => {
        const { http } = await load();
        transport = async () => new Response(null, { status: 302, headers: { location: `${SITE}/elsewhere` } });
        await expect(http.importRequest(`${SITE}/x`, { method: 'GET' })).rejects.toMatchObject({ code: 'REDIRECT_REFUSED' });
    });

    it('an answer past 16 MB is refused', async () => {
        const { http } = await load();
        transport = async () => new Response(new Uint8Array(http.IMPORT_JSON_MAX_BYTES + 10), { status: 200 });
        await expect(http.importRequest(`${SITE}/x`, { method: 'GET' })).rejects.toThrow();
    });
});

describe('downloadFromSource: the media hop', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-http-'));
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
    let n = 0;
    const target = () => path.join(dir, `f${++n}`);

    it('follows one redirect to the media origin without the credential and streams the bytes', async () => {
        const { http } = await load();
        transport = async (url) =>
            new URL(url).origin === MEDIA ? new Response('hello', { status: 200 }) : new Response(null, { status: 303, headers: { location: `${MEDIA}/file/1/binary?token=t` } });
        const file = target();
        expect(await http.downloadFromSource(`${SITE}/rest/api/3/attachment/content/1`, { Authorization: 'Basic abc' }, file, BigInt(100))).toBe(BigInt(5));
        expect(fs.readFileSync(file, 'utf8')).toBe('hello');
        expect(sent.map((s) => [new URL(s.url).origin, s.headers.get('authorization')])).toEqual([
            [SITE, 'Basic abc'],
            [MEDIA, null],
        ]);
    });

    it('a redirect to any other host, or a second redirect, is refused; nothing is written', async () => {
        const { http } = await load();
        for (const location of ['https://169.254.169.254/latest/meta-data/', 'https://evil.test/x', `${SITE}/again`, 'http://api.media.atlassian.com/file']) {
            transport = async () => new Response(null, { status: 302, headers: { location } });
            const file = target();
            await expect(http.downloadFromSource(`${SITE}/a/1`, {}, file, BigInt(100))).rejects.toMatchObject({ code: 'REDIRECT_REFUSED' });
            expect(fs.existsSync(file)).toBe(false);
        }
        expect(sent.some((s) => s.url.includes('169.254.169.254') || s.url.includes('evil.test'))).toBe(false);
        transport = async (url) => new Response(null, { status: 302, headers: { location: new URL(url).origin === MEDIA ? `${MEDIA}/second` : `${MEDIA}/first` } });
        await expect(http.downloadFromSource(`${SITE}/a/1`, {}, target(), BigInt(100))).rejects.toMatchObject({ code: 'REDIRECT_REFUSED' });
    });

    it('a body past the bound is refused and its file removed, whether declared or streamed', async () => {
        const { http } = await load();
        transport = async () => new Response('x'.repeat(50), { status: 200, headers: { 'content-length': '50' } });
        const declared = target();
        await expect(http.downloadFromSource(`${SITE}/a/1`, {}, declared, BigInt(10))).rejects.toMatchObject({ name: 'ImportDownloadTooLargeError' });
        expect(fs.existsSync(declared)).toBe(false);
        transport = async () =>
            new Response(
                new ReadableStream({
                    start(c) {
                        for (let i = 0; i < 5; i++) c.enqueue(new TextEncoder().encode('x'.repeat(10)));
                        c.close();
                    },
                }),
                { status: 200 },
            );
        const streamed = target();
        await expect(http.downloadFromSource(`${SITE}/a/1`, {}, streamed, BigInt(25))).rejects.toMatchObject({ name: 'ImportDownloadTooLargeError' });
        expect(fs.existsSync(streamed)).toBe(false);
    });
});

describe("Linear's API and its files", () => {
    const API = 'https://api.linear.app/graphql';
    const FILE = 'https://uploads.linear.app/org/a/b';
    const key = { Authorization: 'lin_api_x' };

    it('are one address and one host, each only for what it is', async () => {
        const { http } = await load();
        expect([API, FILE, 'https://api.linear.app/oauth/token', `${API}?q=1`, 'https://uploads.linear.app.evil.test/a', 'http://uploads.linear.app/a', 'https://linear.app/x'].map(http.importOriginOf)).toEqual(['linear', 'linearFiles', null, null, null, null, null]);
        await expect(http.importRequest(FILE, { method: 'GET', headers: key })).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
        await expect(http.downloadFromSource(API, key, '/nowhere', BigInt(1))).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
        await expect(http.fileSizeAtSource(`${SITE}/a/1`, key)).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
        expect(sent).toEqual([]);
    });

    it('a 400 is answered with its body, any other refusal thrown', async () => {
        const { http, errors } = await load();
        transport = async () => json({ errors: [] }, 400, { 'retry-after': '3' });
        expect(await http.importRequest(API, { method: 'POST', body: '{}' })).toEqual({ status: 400, json: { errors: [] }, retryAfterMs: 3_000 });
        await expect(http.importRequest(`${SITE}/x`, { method: 'GET' })).rejects.toMatchObject({ name: 'ImportSourceHttpError', status: 400 });
        transport = async () => json({}, 401);
        await expect(http.importRequest(API, { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(errors.IntegrationAuthError);
    });

    it("a file's size is what the answer says it is, and null for a file not given, moved or without one", async () => {
        const { http, errors } = await load();
        const sizeOf = async (status: number, headers: Record<string, string> = {}) => {
            transport = async () => new Response(null, { status, headers });
            return http.fileSizeAtSource(FILE, key);
        };
        expect([
            await sizeOf(206, { 'content-range': 'bytes 0-0/2048' }),
            await sizeOf(200, { 'content-length': '77' }),
            await sizeOf(416, { 'content-range': 'bytes */0' }),
            await sizeOf(206, { 'content-range': 'bytes 0-0/*' }),
            await sizeOf(404),
            await sizeOf(403),
            await sizeOf(302, { location: 'https://evil.test/x' }),
        ]).toEqual([2048, 77, 0, null, null, null, null]);
        expect(sent.map((s) => [new URL(s.url).host, s.headers.get('range')])).toEqual(Array.from({ length: 7 }, () => ['uploads.linear.app', 'bytes=0-0']));
        await expect(sizeOf(401)).rejects.toBeInstanceOf(errors.IntegrationAuthError);
        await expect(sizeOf(500)).rejects.toMatchObject({ status: 500 });
    });

    it("a file that redirects is not followed, to Atlassian's media origin neither", async () => {
        const { http } = await load();
        transport = async () => new Response(null, { status: 302, headers: { location: `${MEDIA}/file/1` } });
        await expect(http.downloadFromSource(FILE, key, '/nowhere', BigInt(10))).rejects.toMatchObject({ code: 'REDIRECT_REFUSED' });
        expect(sent).toHaveLength(1);
    });
});
