/**
 * Web Bot Auth Phase 3 — judging a signed request at our own public door.
 *
 * The requests are signed by Cloudflare's reference library
 * (`web-bot-auth`, an exactly pinned devDependency that never runs in
 * production) and by a published vector, so a verifier that agreed only with
 * our own signer would fail here. The network is a map of directories that
 * counts what it is asked for: "costs no fetch" is a number, not a reading of
 * the code.
 */
import fs from 'node:fs';
import path from 'node:path';

import { sign, type SignOptions } from 'web-bot-auth';
import { signerFromJWK } from 'web-bot-auth/crypto';

import { DIRECTORY_MEDIA_TYPE, DIRECTORY_PATH } from '@/lib/web-bot-auth/directory';
import { createKeyDirectories } from '@/lib/web-bot-auth/directory-reader';
import { webBotAuthKeyFromSeed, type WebBotAuthKey } from '@/lib/web-bot-auth/key';
import { signRequest } from '@/lib/web-bot-auth/sign';
import {
    CLOCK_SKEW_SECONDS,
    MAX_SIGNATURE_AGENT_CHARS,
    MAX_SIGNATURE_CHARS,
    MAX_SIGNATURE_INPUT_CHARS,
    MAX_WINDOW_SECONDS,
    verifySignedRequest,
    type SignedRequestVerdict,
} from '@/lib/web-bot-auth/verify';

const AUTHORITY = 'trust.inflect.example';
const PAGE = `https://${AUTHORITY}/trust/acme`;
const NOW = 1_797_811_200;
const AGENT = 'https://agent.example';
const DIRECTORY = `${AGENT}${DIRECTORY_PATH}`;

const seedKey = (byte: string) => webBotAuthKeyFromSeed(byte.repeat(32)) as WebBotAuthKey;
const KEY = seedKey('a1');
const OTHER = seedKey('b2');
const signerOf = (byte: string, key: WebBotAuthKey) =>
    signerFromJWK({ ...key.publicJwk, d: Buffer.from(byte.repeat(32), 'hex').toString('base64url') });

type SentHeaders = Record<string, string>;

/** Sign with the reference library, as a visiting agent would. */
async function agentSigns(over: { url?: string; agent?: string; by?: [string, WebBotAuthKey]; options?: Partial<SignOptions> } = {}): Promise<SentHeaders> {
    const agent = over.agent ?? `"${AGENT}"`;
    const [byte, key] = over.by ?? (['a1', KEY] as const);
    const fields = await sign(new Request(over.url ?? PAGE, { headers: { 'signature-agent': agent } }), {
        signer: await signerOf(byte, key),
        created: new Date(NOW * 1000),
        expires: new Date((NOW + 60) * 1000),
        ...over.options,
    });
    return { 'signature-agent': agent, 'signature-input': fields.signatureInput, signature: fields.signature };
}

/** Our door: the page, the clock, and a network that lists the directories it is asked for. */
function door(published: Record<string, WebBotAuthKey[]> = { [DIRECTORY]: [KEY] }) {
    const fetched: string[] = [];
    let now = NOW + 1;
    const directories = createKeyDirectories({
        now: () => now * 1000,
        fetchImpl: async (url) => {
            fetched.push(url);
            const keys = published[url];
            if (!keys) return new Response('', { status: 404 });
            return new Response(JSON.stringify({ keys: keys.map((k) => k.publicJwk) }), { headers: { 'content-type': DIRECTORY_MEDIA_TYPE } });
        },
    });
    return {
        fetched,
        at: (seconds: number) => {
            now = seconds;
        },
        judge: (headers: SentHeaders, request: { url?: string; method?: string } = {}): Promise<SignedRequestVerdict> => {
            const url = new URL(request.url ?? PAGE);
            return verifySignedRequest(
                { method: request.method ?? 'GET', path: url.pathname, search: url.search, header: (n) => headers[n] ?? null },
                { authority: AUTHORITY, now, directories },
            );
        },
    };
}

const VERIFIED: SignedRequestVerdict = {
    outcome: 'verified',
    agent: { directoryOrigin: AGENT, directoryUrl: DIRECTORY, keyid: KEY.keyid },
};

describe('a request signed by the reference library is verified', () => {
    it('with the Signature-Agent header as a bare string', async () => {
        const d = door();
        expect(await d.judge(await agentSigns())).toEqual(VERIFIED);
        expect(d.fetched).toEqual([DIRECTORY]);
    });

    it('with the header as a dictionary, covering the member the signature names', async () => {
        const agent = `other="https://bystander.example", mine="${AGENT}"`;
        const headers = await agentSigns({ agent, options: { signatureAgentKey: 'mine' } });
        expect(headers['signature-input']).toContain('"signature-agent";key="mine"');
        expect(await door().judge(headers)).toEqual(VERIFIED);
    });

    it('with the whole target URI covered in place of the authority', async () => {
        const url = `${PAGE}?utm=1`;
        const headers = await agentSigns({ url, options: { target: '@target-uri' } });
        expect(await door().judge(headers, { url })).toEqual(VERIFIED);
        expect(await door().judge(headers, { url: PAGE })).toEqual({ outcome: 'invalid', reason: 'signature_mismatch' });
    });

    it('with more of the request covered', async () => {
        const headers = await agentSigns({ options: { additionalComponents: ['@method', '@path'] } });
        expect(await door().judge(headers)).toEqual(VERIFIED);
        expect(await door().judge(headers, { method: 'POST' })).toEqual({ outcome: 'invalid', reason: 'signature_mismatch' });
    });

    it('and so is our own signer, so a monitor pointed at a trust center is recognised', async () => {
        const s = signRequest({ method: 'GET', url: PAGE }, KEY, { now: NOW, directoryAuthority: 'agent.example' });
        const headers = Object.fromEntries(Object.entries(s.headers).map(([k, v]) => [k.toLowerCase(), v]));
        expect(await door().judge(headers)).toEqual(VERIFIED);
    });

    it('the published vector verifies at its own site and time, and at no other site', async () => {
        const [v] = (
            JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../evals/web-bot-auth/vectors.json'), 'utf8')) as {
                requests: { url: string; now: number; keyid: string; x: string; signatureAgent: string; signatureInput: string; signature: string }[];
            }
        ).requests;
        const directories = createKeyDirectories({
            fetchImpl: async () =>
                new Response(JSON.stringify({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: v.x }] }), { headers: { 'content-type': DIRECTORY_MEDIA_TYPE } }),
        });
        const headers: SentHeaders = { 'signature-agent': v.signatureAgent, 'signature-input': v.signatureInput, signature: v.signature };
        const url = new URL(v.url);
        const at = (authority: string) =>
            verifySignedRequest({ method: 'GET', path: url.pathname, search: '', header: (n) => headers[n] ?? null }, { authority, now: v.now, directories });
        expect(await at(url.host)).toMatchObject({ outcome: 'verified', agent: { directoryOrigin: 'https://signature-agent.test', keyid: v.keyid } });
        expect(await at(AUTHORITY)).toEqual({ outcome: 'invalid', reason: 'signature_mismatch' });
    });
});

describe('nothing is fetched for a request that can be refused without a key', () => {
    const cases: [string, SignedRequestVerdict, (h: SentHeaders) => SentHeaders | Promise<SentHeaders>][] = [
        ['no signature headers at all', { outcome: 'unsigned' }, () => ({})],
        ['only a Signature-Agent', { outcome: 'unsigned' }, (h) => ({ 'signature-agent': h['signature-agent'] })],
        ['a signature made for another purpose', { outcome: 'unsigned' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace('tag="web-bot-auth"', 'tag="other"') })],
        ['a Signature-Input with no Signature', { outcome: 'invalid', reason: 'malformed' }, ({ signature: _s, ...h }) => h],
        ['a Signature with no Signature-Input', { outcome: 'invalid', reason: 'malformed' }, ({ 'signature-input': _i, ...h }) => h],
        ['a Signature-Input that is not a dictionary', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, 'signature-input': 'not a dictionary' })],
        ['a Signature under another label', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, signature: h.signature.replace(/^[^=]+=/, 'elsewhere=') })],
        ['a Signature of the wrong length', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, signature: h.signature.replace(/:.*:/, ':AQID:') })],
        ['a Signature-Agent that is no string', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, 'signature-agent': 'https://agent.example' })],
        ['an oversized Signature-Input', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, 'signature-input': `${h['signature-input']};z="${'x'.repeat(MAX_SIGNATURE_INPUT_CHARS)}"` })],
        ['an oversized Signature', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, signature: `${h.signature}, z=:${'AAAA'.repeat(MAX_SIGNATURE_CHARS / 4)}:` })],
        ['an oversized Signature-Agent', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, 'signature-agent': `"https://${'a'.repeat(MAX_SIGNATURE_AGENT_CHARS)}.example"` })],
        ['a keyid that is no thumbprint', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace(KEY.keyid, 'my-key') })],
        ['an expiry before its creation', { outcome: 'invalid', reason: 'malformed' }, () => agentSignsRaw(`created=${NOW + 9};expires=${NOW + 9}`)],
        ['no expiry', { outcome: 'invalid', reason: 'malformed' }, () => agentSignsRaw(`created=${NOW}`)],
        ['a component covered twice', { outcome: 'invalid', reason: 'malformed' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace('("@authority"', '("@authority" "@authority"') })],
        ['a window that has closed', { outcome: 'invalid', reason: 'expired' }, () => agentSigns({ options: { created: at(-120), expires: at(-60) } })],
        ['a creation time ahead of any honest clock', { outcome: 'invalid', reason: 'not_yet_valid' }, () => agentSigns({ options: { created: at(CLOCK_SKEW_SECONDS + 60), expires: at(CLOCK_SKEW_SECONDS + 120) } })],
        ['a window longer than a day', { outcome: 'unverified', reason: 'window_too_long' }, () => agentSigns({ options: { expires: at(MAX_WINDOW_SECONDS + 1) } })],
        ['the authority not covered', { outcome: 'invalid', reason: 'authority_not_covered' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace('"@authority" ', '') })],
        ['the Signature-Agent not covered', { outcome: 'invalid', reason: 'agent_not_covered' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace(' "signature-agent"', '') })],
        ['no Signature-Agent, so no directory to ask', { outcome: 'unverified', reason: 'no_directory' }, ({ 'signature-agent': _a, ...h }) => ({ ...h, 'signature-input': h['signature-input'].replace(' "signature-agent"', '') })],
        ['a covered header that did not arrive', { outcome: 'invalid', reason: 'component_missing' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace('("@authority"', '("@authority" "x-absent"') })],
        ['a component this verifier does not know', { outcome: 'unverified', reason: 'unsupported_component' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace('("@authority"', '("@authority" "@status"') })],
        ['another algorithm', { outcome: 'unverified', reason: 'unsupported_algorithm' }, (h) => ({ ...h, 'signature-input': h['signature-input'].replace('alg="ed25519"', 'alg="rsa-pss-sha512"') })],
        ['two signatures that both claim the tag', { outcome: 'unverified', reason: 'several_signatures' }, (h) => ({ ...h, 'signature-input': `${h['signature-input']}, ${h['signature-input'].replace(/^[^=]+=/, 'second=')}` })],
    ];
    const at = (offset: number) => new Date((NOW + offset) * 1000);
    async function agentSignsRaw(window: string): Promise<SentHeaders> {
        const h = await agentSigns();
        return { ...h, 'signature-input': h['signature-input'].replace(/created=\d+/, window).replace(/;expires=\d+(?=;tag|;nonce|$)/, '') };
    }

    it.each(cases)('%s', async (_what, verdict, tamper) => {
        const d = door();
        const headers = await tamper(await agentSigns());
        expect(await d.judge(headers)).toEqual(verdict);
        expect(d.fetched).toEqual([]);
    });

    it.each([
        'http://agent.example',
        'https://127.0.0.1',
        'https://10.0.0.8',
        'https://169.254.169.254',
        'https://[fd00::1]',
        'https://metadata.google.internal',
        'https://localhost',
        'https://redis',
        'https://agent.example:6379',
        'https://agent.example/steer/me/here',
        'data:application/json,{}',
    ])('a Signature-Agent naming %s', async (agent) => {
        const d = door();
        // Swapped in after signing: the reference library refuses to sign for some of these.
        const headers = { ...(await agentSigns()), 'signature-agent': `"${agent}"` };
        expect(await d.judge(headers)).toEqual({ outcome: 'unverified', reason: 'directory_url_refused' });
        expect(d.fetched).toEqual([]);
    });
});

describe('what the directory decides', () => {
    it('a directory that cannot be read is unverified, and the signature is not judged', async () => {
        expect(await door({}).judge(await agentSigns())).toEqual({ outcome: 'unverified', reason: 'directory_unavailable' });
    });

    it('a key the directory does not list is unverified', async () => {
        expect(await door({ [DIRECTORY]: [OTHER] }).judge(await agentSigns())).toEqual({ outcome: 'unverified', reason: 'unknown_key' });
    });

    it('a listed key that did not make this signature is invalid', async () => {
        const headers = await agentSigns({ by: ['b2', OTHER] });
        const claimed = { ...headers, 'signature-input': headers['signature-input'].replace(OTHER.keyid, KEY.keyid) };
        expect(await door().judge(claimed)).toEqual({ outcome: 'invalid', reason: 'signature_mismatch' });
    });

    // Anybody may publish a copy of somebody's PUBLIC key. If the label were the
    // key alone, a mirror would lend its own name to that somebody's requests.
    it('the label is the directory AND the key: a mirror cannot take a request over', async () => {
        const mirror = 'https://mirror.example';
        const d = door({ [DIRECTORY]: [KEY], [`${mirror}${DIRECTORY_PATH}`]: [KEY] });
        const headers = await agentSigns();
        expect(await d.judge({ ...headers, 'signature-agent': `"${mirror}"` })).toEqual({ outcome: 'invalid', reason: 'signature_mismatch' });
        const viaMirror = await d.judge(await agentSigns({ agent: `"${mirror}"` }));
        expect(viaMirror).toMatchObject({ outcome: 'verified', agent: { directoryOrigin: mirror, keyid: KEY.keyid } });
        expect(viaMirror).not.toEqual(VERIFIED);
    });

    it('a signature made for another site does not verify here, whatever Host the request claims', async () => {
        const headers = await agentSigns({ url: 'https://elsewhere.example/trust/acme' });
        expect(await door().judge({ ...headers, host: 'elsewhere.example' })).toEqual({ outcome: 'invalid', reason: 'signature_mismatch' });
    });

    it('an outage of the directory after a first read does not take the label away', async () => {
        const published: Record<string, WebBotAuthKey[]> = { [DIRECTORY]: [KEY] };
        const d = door(published);
        expect(await d.judge(await agentSigns())).toEqual(VERIFIED);
        delete published[DIRECTORY];
        const later = NOW + 3 * 3600;
        d.at(later);
        const headers = await agentSigns({ options: { created: new Date(later * 1000), expires: new Date((later + 60) * 1000) } });
        expect(await d.judge(headers)).toEqual(VERIFIED);
        expect(d.fetched).toHaveLength(2);
    });

    it('a covered header value cannot forge a line of what was signed', async () => {
        const h = await agentSigns();
        const covering = { ...h, 'signature-input': h['signature-input'].replace('("@authority"', '("@authority" "x-note"') };
        const d = door();
        expect(await d.judge({ ...covering, 'x-note': 'a\n"@method": GET' })).toEqual({ outcome: 'invalid', reason: 'malformed' });
        expect(d.fetched).toEqual([]);
    });
});
