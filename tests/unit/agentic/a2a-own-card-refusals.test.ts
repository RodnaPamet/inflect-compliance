/**
 * The workspace's own A2A card: the refusals and orderings the round-trip
 * suites do not reach (`src/lib/agentic/a2a/own-card.ts`).
 *
 * Three things are held here. A signer refuses to put out a card whose JWS
 * would not verify, whichever half fails. The verifiers refuse a card that is
 * not shaped as Inflect's (a missing signature block, a key entry with a
 * malformed ML-DSA half, a JWS list whose entries are not entries) rather than
 * accept it on what is left, and a trusted key that cannot be parsed vouches
 * for nothing. And every list of skills a card carries is in id order, so a
 * peer's pin over the bytes does not move with the caller's order.
 */
import { signWithSuite } from '@/lib/security/signature-suite';
import { a2aSigningKeyFromSeed } from '@/lib/agentic/a2a/signing-key';
import {
    buildInflectAgentCard,
    buildInflectExtendedPeerCard,
    buildInflectHostConsumerCard,
    cardSigningKey,
    signInflectAgentCard,
    verifyInflectAgentCard,
    verifyInflectCardJws,
    type A2aCardSigner,
} from '@/lib/agentic/a2a/own-card';
import { memoCardSigner, newHybridKey } from '../../helpers/a2a-hybrid';

const NOW = new Date('2026-12-19T12:00:00Z');
const edKey = a2aSigningKeyFromSeed('7'.repeat(64))!;
const hybrid = newHybridKey('8'.repeat(64), '9'.repeat(64));

const input = (current: { publicKeyHex: string; fingerprint: string; publicKeyMlDsa?: string | null }) => ({
    origin: 'https://app.inflect.test',
    tenantSlug: 'acme',
    current,
    previous: null,
    now: NOW,
});
const edCurrent = { publicKeyHex: edKey.publicKeyHex, fingerprint: edKey.fingerprint };
const hybridCurrent = {
    publicKeyHex: hybrid.ed.publicKeyHex,
    fingerprint: hybrid.ed.fingerprint,
    publicKeyMlDsa: hybrid.ml.publicKeyHex,
};
const edSigner: A2aCardSigner = { privateKey: edKey.privateKey, fingerprint: edKey.fingerprint, mlDsa: null };
const wire = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

async function signedEdCard(): Promise<Record<string, unknown>> {
    return wire(await signInflectAgentCard(buildInflectAgentCard(input(edCurrent)), edSigner));
}

async function signedHybridCard(): Promise<Record<string, unknown>> {
    return wire(await signInflectAgentCard(buildInflectAgentCard(input(hybridCurrent)), memoCardSigner(hybrid)));
}

/** A protected header, base64url, as a JWS entry carries it. */
const headerOf = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

describe('signing refuses a card whose JWS would not verify', () => {
    it('refuses a card whose current entry names no Ed25519 key, though its fingerprint is the signer\'s', async () => {
        // The fingerprint check passes, so Inflect's own signature is made; the
        // JWS embeds the key the card names, and there is none to embed.
        const unsigned = buildInflectAgentCard(input({ publicKeyHex: 'not-a-key', fingerprint: edKey.fingerprint }));

        await expect(signInflectAgentCard(unsigned, edSigner)).rejects.toThrow(
            'An Inflect agent card names a current key that is not Ed25519',
        );
    });

    it('refuses a hybrid card whose ML-DSA JWS does not verify, though the card signature did', async () => {
        let calls = 0;
        const signer: A2aCardSigner = {
            privateKey: hybrid.ed.privateKey,
            fingerprint: hybrid.ed.fingerprint,
            mlDsa: {
                publicKeyHex: hybrid.ml.publicKeyHex,
                // The first signature (over the card) is genuine; the second
                // (over the JWS input) is the right length and signs nothing.
                sign: async (message: Buffer) => {
                    calls += 1;
                    return calls === 1
                        ? signWithSuite('ml-dsa-65', message, { 'ml-dsa-65': hybrid.ml.privateKey })
                        : Buffer.alloc(3309, 3);
                },
            },
        };

        await expect(signInflectAgentCard(buildInflectAgentCard(input(hybridCurrent)), signer)).rejects.toThrow(
            'A card JWS did not verify under the key that made it',
        );
        expect(calls).toBe(2);
    });
});

describe('the JWS verifier', () => {
    it.each([
        ['a value that is not an object', 'card'],
        ['null', null],
        ['an array', []],
    ])('refuses %s', (_label, card) => {
        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(false);
    });

    it('refuses a card that carries no JWS list', async () => {
        const card = await signedEdCard();
        delete card.signatures;
        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(false);
        card.signatures = { protected: 'x', signature: 'y' };
        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(false);
    });

    it('refuses under a trusted key that does not parse', async () => {
        const card = await signedEdCard();
        expect(verifyInflectCardJws(card, 'zz')).toBe(false);
    });

    it('skips entries that are not entries, and refuses when none is left to verify', async () => {
        const card = await signedEdCard();
        card.signatures = [
            null,
            'a string',
            { protected: 42, signature: 'x' },
            { protected: 'eyJ', signature: 42 },
            // A header that is not JSON.
            { protected: Buffer.from('{not json', 'utf8').toString('base64url'), signature: 'x' },
            // A header that is JSON null.
            { protected: headerOf(null), signature: 'x' },
            // The right alg under another key's id.
            { protected: headerOf({ alg: 'EdDSA', kid: 'someone-else' }), signature: 'x' },
        ];

        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(false);
    });

    it('still finds the genuine entry behind ones it skips', async () => {
        const card = await signedEdCard();
        card.signatures = [null, { protected: headerOf(null), signature: 'x' }, ...(card.signatures as unknown[])];

        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(true);
    });

    it('refuses an entry under the key\'s own id whose signature is the wrong length', async () => {
        const card = await signedEdCard();
        const [genuine] = card.signatures as Array<{ protected: string; signature: string }>;
        card.signatures = [{ protected: genuine.protected, signature: Buffer.alloc(63, 1).toString('base64url') }];

        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(false);
    });

    it('refuses an entry under the key\'s own id whose signature does not verify', async () => {
        const card = await signedEdCard();
        const [genuine] = card.signatures as Array<{ protected: string; signature: string }>;
        card.signatures = [{ protected: genuine.protected, signature: Buffer.alloc(64, 1).toString('base64url') }];

        expect(verifyInflectCardJws(card, edKey.publicKeyHex)).toBe(false);
    });

    it('requires the ML-DSA entry of a hybrid key, not the EdDSA one alone', async () => {
        const card = await signedHybridCard();
        expect(verifyInflectCardJws(card, hybrid.halves)).toBe(true);

        const [eddsa] = card.signatures as unknown[];
        card.signatures = [eddsa];
        expect(verifyInflectCardJws(card, hybrid.halves)).toBe(false);
    });
});

describe('the card verifier', () => {
    it.each([
        ['no signature block', (c: Record<string, unknown>) => delete c['x-inflect-signature']],
        ['a signature block with no algorithm', (c: Record<string, unknown>) => {
            c['x-inflect-signature'] = { ...(c['x-inflect-signature'] as object), alg: 7 };
        }],
        ['a signature block with no fingerprint', (c: Record<string, unknown>) => {
            c['x-inflect-signature'] = { ...(c['x-inflect-signature'] as object), keyFingerprint: null };
        }],
        ['a signature block with no value', (c: Record<string, unknown>) => {
            c['x-inflect-signature'] = { ...(c['x-inflect-signature'] as object), value: 1 };
        }],
        ['no Inflect block', (c: Record<string, unknown>) => delete c['x-inflect']],
        ['signing keys that are not a list', (c: Record<string, unknown>) => {
            c['x-inflect'] = { ...(c['x-inflect'] as object), signingKeys: {} };
        }],
    ])('calls a card with %s malformed', async (_label, spoil) => {
        const card = await signedEdCard();
        spoil(card);

        expect(verifyInflectAgentCard(card, edKey.publicKeyHex)).toEqual({ ok: false, reason: 'MALFORMED' });
    });

    it('refuses to judge a card under a trusted key that does not parse', async () => {
        expect(verifyInflectAgentCard(await signedEdCard(), 'zz')).toEqual({ ok: false, reason: 'KEY_INVALID' });
    });

    it('reads past a key list entry that is not an object to find the current key', async () => {
        const card = await signedEdCard();
        const inflect = card['x-inflect'] as { signingKeys: unknown[] };
        inflect.signingKeys = [null, ...inflect.signingKeys];

        // The list is signed, so the card no longer verifies; what matters is
        // that it is judged on its signature, not refused as having no key.
        expect(verifyInflectAgentCard(card, edKey.publicKeyHex)).toEqual({ ok: false, reason: 'SIGNATURE_INVALID' });
    });

    it.each([
        ['too short', 'ab'.repeat(10)],
        ['not hex', 'z'.repeat(3904)],
        ['not a string', 12],
    ])('calls a current entry whose ML-DSA half is %s malformed', async (_label, half) => {
        const card = await signedHybridCard();
        const inflect = card['x-inflect'] as { signingKeys: Array<Record<string, unknown>> };
        inflect.signingKeys[0].publicKeyMlDsa = half;

        expect(verifyInflectAgentCard(card, hybrid.halves)).toEqual({ ok: false, reason: 'MALFORMED' });
        expect(cardSigningKey(card)).toBeNull();
    });
});

describe('reading the signing key a card names', () => {
    it('reads past a key list entry that is not an object, and finds no current key without one', async () => {
        const card = await signedEdCard();
        const inflect = card['x-inflect'] as { signingKeys: unknown[] };
        inflect.signingKeys = [null];

        expect(cardSigningKey(card)).toBeNull();
    });

    it('names nothing when the current entry carries no public key', async () => {
        const card = await signedEdCard();
        const inflect = card['x-inflect'] as { signingKeys: Array<Record<string, unknown>> };
        inflect.signingKeys[0].publicKey = 42;

        expect(cardSigningKey(card)).toBeNull();
    });

    it('names the key of a card that verifies under it', async () => {
        expect(cardSigningKey(await signedEdCard())).toEqual({
            publicKey: edKey.publicKeyHex,
            publicKeyMlDsa: null,
            fingerprint: edKey.fingerprint,
        });
    });
});

describe('the skills a card lists are in id order', () => {
    const skill = (id: string, name: string) => ({ id, name, description: `${name}.`, tags: [] });
    const SKILLS = [skill('b-review', 'Second'), skill('a-intake', 'First'), skill('b-review', 'Second again')];

    it('on the host-consumer card, whatever order the caller gives', () => {
        const card = buildInflectHostConsumerCard({ ...input(edCurrent), skills: SKILLS });

        expect(card.skills.map((s) => s.name)).toEqual(['First', 'Second', 'Second again']);
    });

    it('on a peer\'s extended card, whatever order its credential gives', () => {
        const card = buildInflectExtendedPeerCard({
            ...input(edCurrent),
            view: { skills: [...SKILLS].reverse(), inboundMessagesPerHour: 30, pushUrl: null },
        });

        expect(card.skills.map((s) => s.id)).toEqual(['a-intake', 'b-review', 'b-review']);
        expect(card['x-inflect-peer']).toEqual({ inboundMessagesPerHour: 30, pushUrl: null });
    });
});
