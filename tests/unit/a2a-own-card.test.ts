/**
 * Inflect's own A2A agent card (#3742; threat-model R19), the pure half: what it
 * names, that it verifies against the tenant's key and fails when tampered,
 * that a rotation's previous key is named only for its grace period, and that
 * the card names nothing beyond the pinning fields — asserted over the WHOLE
 * document, not a sample of it.
 */
import { a2aSigningKeyFromSeed, mintA2aSigningSeed } from '@/lib/agentic/a2a/signing-key';
import {
    A2A_PREVIOUS_KEY_GRACE_MS,
    CARD_MEMBERS,
    a2aOriginFrom,
    buildInflectAgentCard,
    cardSigningKey,
    inflectA2aIdentity,
    signInflectAgentCard,
    verifyInflectAgentCard,
    type InflectAgentCard,
} from '@/lib/agentic/a2a/own-card';

function key() {
    const k = a2aSigningKeyFromSeed(mintA2aSigningSeed());
    if (!k) throw new Error('no key');
    return k;
}

const ORIGIN = 'https://app.inflect.test';
const NOW = new Date('2026-10-20T12:00:00Z');

async function cardFor(slug: string, current = key(), previous: { k: ReturnType<typeof key>; retiredAt: Date } | null = null) {
    const unsigned = buildInflectAgentCard({
        origin: ORIGIN,
        tenantSlug: slug,
        current: { publicKeyHex: current.publicKeyHex, fingerprint: current.fingerprint },
        previous: previous
            ? { publicKeyHex: previous.k.publicKeyHex, fingerprint: previous.k.fingerprint, retiredAt: previous.retiredAt }
            : null,
        now: NOW,
    });
    return { card: (await signInflectAgentCard(unsigned, current)), current };
}

/** Every string anywhere in a JSON value, keys included. */
function everyString(value: unknown, out: string[] = []): string[] {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => everyString(v, out));
    else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
            out.push(k);
            everyString(v, out);
        }
    }
    return out;
}

describe('the card names the endpoint, the identity and the key in force', () => {
    it('at the per-tenant addresses', async () => {
        const { card, current } = (await cardFor('acme'));
        expect(card.url).toBe(`${ORIGIN}/api/a2a/acme`);
        expect(card['x-inflect'].identity).toBe(`${ORIGIN}/api/a2a/acme/agent-card.json`);
        expect(card['x-inflect'].identity).toBe(inflectA2aIdentity(ORIGIN, 'acme'));
        expect(card['x-inflect'].signingKeys).toEqual([
            { publicKey: current.publicKeyHex, fingerprint: current.fingerprint, status: 'CURRENT' },
        ]);
        expect(card['x-inflect-signature']).toMatchObject({ alg: 'Ed25519', keyFingerprint: current.fingerprint });
    });

    it('declares streaming and push together, so a peer re-approves the card once (#6123)', async () => {
        expect((await cardFor('acme')).card.capabilities).toEqual({ streaming: true, pushNotifications: true });
    });

    it('is the same bytes each time it is built, so a peer\'s pin holds until a key changes', async () => {
        const k = key();
        expect(JSON.stringify((await cardFor('acme', k)).card)).toBe(JSON.stringify((await cardFor('acme', k)).card));
    });
});

describe('the signature', () => {
    it('verifies against the tenant\'s key', async () => {
        const { card, current } = (await cardFor('acme'));
        expect(verifyInflectAgentCard(card, current.publicKeyHex)).toEqual({ ok: true });
        // Survives the trip a peer makes: serialised, fetched, parsed.
        expect(verifyInflectAgentCard(JSON.parse(JSON.stringify(card)), current.publicKeyHex)).toEqual({ ok: true });
    });

    /** The card as a peer holds it after `JSON.parse`: every member writable. */
    type Parsed = {
        url: string;
        description: string;
        'x-inflect': { identity: string; signingKeys: { publicKey: string }[] };
        'x-inflect-signature': { value: string };
    };
    it.each<[string, (c: Parsed) => void]>([
        ['the endpoint', (c) => { c.url = 'https://evil.example/api/a2a/acme'; }],
        ['the identity', (c) => { c['x-inflect'].identity = 'https://evil.example/card'; }],
        ['a key', (c) => { c['x-inflect'].signingKeys[0].publicKey = '00'.repeat(32); }],
        ['the description', (c) => { c.description += ' '; }],
        ['the signature', (c) => { c['x-inflect-signature'].value = 'ab'.repeat(64); }],
    ])('fails when %s is tampered with', async (_label, tamper) => {
        const { card, current } = (await cardFor('acme'));
        const copy = JSON.parse(JSON.stringify(card));
        tamper(copy);
        expect(verifyInflectAgentCard(copy, current.publicKeyHex).ok).toBe(false);
    });

    it('fails against any other key, and cannot vouch for itself with one it names', async () => {
        const { card } = (await cardFor('acme'));
        const other = key();
        expect(verifyInflectAgentCard(card, other.publicKeyHex)).toEqual({ ok: false, reason: 'KEY_NOT_NAMED' });
        // A card re-signed by an attacker's key, naming that key: the verifier
        // is not asked which key the card names, it is told which key it trusts.
        const forged = (await cardFor('acme', other)).card;
        expect(verifyInflectAgentCard(forged, (await cardFor('acme')).current.publicKeyHex).ok).toBe(false);
    });

    it('a card is signed only by the key it names as current', async () => {
        const k = key();
        const unsigned = buildInflectAgentCard({
            origin: ORIGIN,
            tenantSlug: 'acme',
            current: { publicKeyHex: k.publicKeyHex, fingerprint: k.fingerprint },
            previous: null,
            now: NOW,
        });
        await expect(signInflectAgentCard(unsigned, key())).rejects.toThrow(/only by the key it names as current/);
    });

    it('refuses a member it does not know, even one that leaves the signature intact', async () => {
        const { card, current } = (await cardFor('acme'));
        const extended = { ...card, agents: ['a'] } as unknown as InflectAgentCard;
        expect(verifyInflectAgentCard(extended, current.publicKeyHex)).toEqual({ ok: false, reason: 'UNEXPECTED_MEMBER' });
        expect(verifyInflectAgentCard('not a card', current.publicKeyHex)).toEqual({ ok: false, reason: 'MALFORMED' });
    });
});

describe('the key a peer is registered with, read from its card (#3752)', () => {
    it('is the CURRENT key, when the card verifies under it', async () => {
        const { card, current } = (await cardFor('acme'));
        // An Ed25519 card names no ML-DSA half (#6090): `null`, never a guess.
        expect(cardSigningKey(card)).toEqual({ publicKey: current.publicKeyHex, publicKeyMlDsa: null, fingerprint: current.fingerprint });
    });

    it('is the CURRENT key, not the previous one, during a rotation', async () => {
        const old = key();
        const { card, current } = (await cardFor('acme', key(), { k: old, retiredAt: new Date(NOW.getTime() - 60_000) }));
        expect(cardSigningKey(card)?.fingerprint).toBe(current.fingerprint);
    });

    it('is nothing when the card names a key it was not signed with', async () => {
        const { card } = (await cardFor('acme'));
        const other = key();
        const swapped = {
            ...card,
            'x-inflect': {
                ...card['x-inflect'],
                signingKeys: card['x-inflect'].signingKeys.map((k) =>
                    k.status === 'CURRENT' ? { ...k, publicKey: other.publicKeyHex, fingerprint: other.fingerprint } : k,
                ),
            },
        };
        expect(cardSigningKey(swapped)).toBeNull();
    });

    it('is nothing when the card has been altered after signing', async () => {
        const { card } = (await cardFor('acme'));
        expect(cardSigningKey({ ...card, description: `${card.description} (edited)` })).toBeNull();
    });

    it('is nothing for a card with no Inflect signing block, or not a card at all', async () => {
        expect(cardSigningKey({ name: 'Other', description: '', url: 'https://peer.example/a2a', skills: [] })).toBeNull();
        expect(cardSigningKey(null)).toBeNull();
        expect(cardSigningKey([])).toBeNull();
    });
});

describe('a rotation', () => {
    const retiredFor = (ms: number) => new Date(NOW.getTime() - ms);

    it('names the previous key during its grace period, with when it stops', async () => {
        const old = key();
        const retiredAt = retiredFor(60_000);
        const { card, current } = (await cardFor('acme', key(), { k: old, retiredAt }));
        expect(card['x-inflect'].signingKeys).toEqual([
            { publicKey: current.publicKeyHex, fingerprint: current.fingerprint, status: 'CURRENT' },
            {
                publicKey: old.publicKeyHex,
                fingerprint: old.fingerprint,
                status: 'PREVIOUS',
                validUntil: new Date(retiredAt.getTime() + A2A_PREVIOUS_KEY_GRACE_MS).toISOString(),
            },
        ]);
        // Signed by the new key, and only the new key.
        expect(verifyInflectAgentCard(card, current.publicKeyHex)).toEqual({ ok: true });
        expect(verifyInflectAgentCard(card, old.publicKeyHex).ok).toBe(false);
    });

    it('names it no longer once the grace period is over', async () => {
        const atEdge = (await cardFor('acme', key(), { k: key(), retiredAt: retiredFor(A2A_PREVIOUS_KEY_GRACE_MS) })).card;
        expect(atEdge['x-inflect'].signingKeys.map((k) => k.status)).toEqual(['CURRENT']);
        const justInside = (await cardFor('acme', key(), { k: key(), retiredAt: retiredFor(A2A_PREVIOUS_KEY_GRACE_MS - 1) })).card;
        expect(justInside['x-inflect'].signingKeys.map((k) => k.status)).toEqual(['CURRENT', 'PREVIOUS']);
    });

    it('does not name a key "retired" in the future', async () => {
        const card = (await cardFor('acme', key(), { k: key(), retiredAt: new Date(NOW.getTime() + 1000) })).card;
        expect(card['x-inflect'].signingKeys.map((k) => k.status)).toEqual(['CURRENT']);
    });
});

describe('the card names nothing beyond the pinning fields', () => {
    let card: Awaited<ReturnType<typeof cardFor>>['card'];
    beforeAll(async () => {
        ({ card } = await cardFor('acme', key(), { k: key(), retiredAt: new Date(NOW.getTime() - 1000) }));
    });

    it('carries exactly the declared members', async () => {
        expect(Object.keys(card).sort()).toEqual([...CARD_MEMBERS].sort());
    });

    it('carries no agent list', async () => {
        expect(card.skills).toEqual([]);
    });

    it('every string in the whole document is a fixed word, the tenant\'s own addresses, or key material', async () => {
        const keyMaterial = new Set(
            card['x-inflect'].signingKeys.flatMap((k) => [k.publicKey, k.fingerprint, k.validUntil ?? '']),
        );
        keyMaterial.add(card['x-inflect-signature'].value);
        // The spec's JWS (#6124): its header and signature are encodings of
        // fixed words and key material, checked below by decoding the header.
        keyMaterial.add(card.signatures[0].protected);
        keyMaterial.add(card.signatures[0].signature);
        const addresses = new Set([card.url, card['x-inflect'].identity]);
        const FIXED = new Set<string>([
            ...CARD_MEMBERS,
            'Inflect',
            card.description,
            'inflect-a2a-card/1',
            'inflect-a2a-receipt/1',
            '0.3.0',
            'JSONRPC',
            'streaming',
            'pushNotifications',
            'text/plain',
            'application/json',
            'peerCredential',
            'type',
            'http',
            'scheme',
            'bearer',
            'format',
            'identity',
            'receipt',
            'signingKeys',
            'publicKey',
            'fingerprint',
            'status',
            'validUntil',
            'CURRENT',
            'PREVIOUS',
            'alg',
            'Ed25519',
            'keyFingerprint',
            'value',
            'protected',
            'signature',
        ]);
        const unexplained = everyString(card).filter((s) => !FIXED.has(s) && !keyMaterial.has(s) && !addresses.has(s));
        expect(unexplained).toEqual([]);
        const header = JSON.parse(Buffer.from(card.signatures[0].protected, 'base64url').toString('utf8')) as Record<
            string,
            unknown
        >;
        const headerStrings = everyString(header).filter(
            (s) => !['alg', 'EdDSA', 'typ', 'JOSE', 'kid', 'jwk', 'kty', 'OKP', 'crv', 'Ed25519', 'x'].includes(s),
        );
        // What is left is the current key's public half (32 bytes, base64url)
        // and its fingerprint, nothing else.
        const currentKey = card['x-inflect'].signingKeys.find((k) => k.status === 'CURRENT');
        expect({ x: /^[A-Za-z0-9_-]{43}$/.test(headerStrings[0] ?? ''), kid: headerStrings[1], count: headerStrings.length }).toEqual({
            x: true,
            kid: currentKey?.fingerprint,
            count: 2,
        });
        // The description is a fixed sentence: it names no tenant.
        expect(card.description).not.toMatch(/acme/i);
    });

    it('two tenants\' cards are distinct, and neither names the other', async () => {
        const one = JSON.stringify((await cardFor('acme')).card);
        const two = JSON.stringify((await cardFor('globex')).card);
        expect(one).not.toBe(two);
        expect(one).not.toContain('globex');
        expect(two).not.toContain('acme');
    });
});

describe('the origin the identity is built on', () => {
    it.each([
        ['https://app.inflect.bg', 'https://app.inflect.bg'],
        ['https://app.inflect.bg/', 'https://app.inflect.bg'],
        ['  https://app.inflect.bg  ', 'https://app.inflect.bg'],
        ['https://app.inflect.bg:8443', 'https://app.inflect.bg:8443'],
    ])('accepts the bare https origin %s', (value, expected) => {
        expect(a2aOriginFrom(value)).toBe(expected);
    });

    it.each([
        [undefined],
        [''],
        ['http://app.inflect.bg'],
        ['https://app.inflect.bg/sub'],
        ['https://user:pw@app.inflect.bg'],
        ['https://app.inflect.bg/?x=1'],
        ['https://app.inflect.bg/#frag'],
        ['not a url'],
    ])('refuses %p, which would make the signed identity something peers cannot reach', (value) => {
        expect(a2aOriginFrom(value)).toBeNull();
    });
});
