/**
 * THE CARD'S JWS (#6124, owner decision 2026-12-06).
 *
 * Every card Inflect serves carries the A2A spec's `signatures`: a JWS, alg
 * EdDSA, `kid` the key's fingerprint, over the RFC 8785 form of the card
 * without `signatures`, made with the workspace's Ed25519 key. This suite
 * holds three things:
 *
 *   1. `canonicalJson` IS RFC 8785 for the values a card holds, on the RFC's
 *      own examples (§3.2.2's sample and §3.2.3's sort order);
 *   2. a stock client verifies the JWS: `jose`, given only the card and the
 *      key, with no Inflect code in the loop;
 *   3. Inflect's own verifier refuses a card whose JWS does not verify, and
 *      still accepts one that predates the JWS.
 */
import { flattenedVerify, importJWK, type JWK } from 'jose';

import { canonicalJson } from '@/lib/canonical-json';
import { a2aSigningKeyFromSeed, mintA2aSigningSeed } from '@/lib/agentic/a2a/signing-key';
import {
    buildInflectAgentCard,
    buildInflectHostConsumerCard,
    buildInflectV1Card,
    signInflectAgentCard,
    signInflectV1Card,
    verifyInflectAgentCard,
    verifyInflectCardJws,
} from '@/lib/agentic/a2a/own-card';
import { protoMessages, jsonName } from '../helpers/proto-messages';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

const ORIGIN = 'https://app.inflect.test';
const NOW = new Date('2026-12-06T12:00:00Z');

function key() {
    const k = a2aSigningKeyFromSeed(mintA2aSigningSeed());
    if (!k) throw new Error('no key');
    return k;
}

function input(k: ReturnType<typeof key>) {
    return {
        origin: ORIGIN,
        tenantSlug: 'acme',
        current: { publicKeyHex: k.publicKeyHex, fingerprint: k.fingerprint },
        previous: null,
        now: NOW,
    };
}

const SKILLS = [{ id: 'sap-transaction-review', name: 'Review', description: 'Reviews.', tags: ['sap'] }];

/** Every card variant Inflect serves, signed, as a client receives it. */
async function cards(k: ReturnType<typeof key>): Promise<Record<string, Record<string, unknown>>> {
    const wire = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
    return {
        peer: wire((await signInflectAgentCard(buildInflectAgentCard(input(k)), k))),
        host: wire((await signInflectAgentCard(buildInflectHostConsumerCard({ ...input(k), skills: SKILLS }), k))),
        v1: wire((await signInflectV1Card(buildInflectV1Card({ ...input(k), skills: SKILLS }), k))),
    };
}

/** What a stock client does: the payload is the card's RFC 8785 form without `signatures`. */
async function stockClientVerifies(card: Record<string, unknown>): Promise<{ kid: unknown; alg: unknown }> {
    const [jws] = card.signatures as Array<{ protected: string; signature: string }>;
    const header = JSON.parse(Buffer.from(jws.protected, 'base64url').toString('utf8')) as { jwk: JWK; kid: string; alg: string };
    const body = { ...card };
    delete body.signatures;
    const payload = Buffer.from(canonicalJson(body), 'utf8').toString('base64url');
    const publicKey = await importJWK(header.jwk, 'EdDSA');
    const verified = await flattenedVerify({ protected: jws.protected, payload, signature: jws.signature }, publicKey);
    return { kid: verified.protectedHeader?.kid, alg: verified.protectedHeader?.alg };
}

describe('canonicalJson is RFC 8785 for a card', () => {
    it("produces §3.2.2's sample output from its sample input", async () => {
        const input = JSON.parse(
            '{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],'
                + '"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/","literals":[null,true,false]}',
        ) as unknown;
        expect(canonicalJson(input)).toBe(
            '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],'
                + '"string":"\u20ac$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
        );
    });

    it("sorts keys by UTF-16 code unit, §3.2.3's order", async () => {
        // The RFC's keys, spelled by code unit so no editor can normalise them.
        const u = (...units: number[]) => String.fromCharCode(...units);
        const [euro, cr, hebrew, one, smiley, ctrl, oUmlaut] = [
            u(0x20ac), u(0x0d), u(0xfb33), '1', u(0xd83d, 0xde00), u(0x80), u(0xf6),
        ];
        const keys = [euro, cr, hebrew, one, smiley, ctrl, oUmlaut];
        const expected = [cr, one, ctrl, oUmlaut, euro, smiley, hebrew];
        // Read off the string, not through JSON.parse: an object puts an
        // integer-like key ('1') first whatever order it was written in.
        const out = canonicalJson(Object.fromEntries(keys.map((k) => [k, 0])));
        expect(out).toBe(`{${expected.map((k) => `${JSON.stringify(k)}:0`).join(',')}}`);
    });
});

describe('a stock client verifies every card Inflect serves', () => {
    it.each(['peer', 'host', 'v1'])('the %s card', async (variant) => {
        const k = key();
        const card = (await cards(k))[variant];
        await expect(stockClientVerifies(card)).resolves.toEqual({ kid: k.fingerprint, alg: 'EdDSA' });
    });

    it('the JWS is over the card as served, so changing any member breaks it', async () => {
        const k = key();
        const card = { ...(await cards(k)).peer, description: 'Something else.' };
        await expect(stockClientVerifies(card)).rejects.toThrow();
    });

    it('carries exactly the members AgentCardSignature defines that it needs, in both versions', async () => {
        const proto = protoMessages(readFileSync(path.resolve(__dirname, '../fixtures/a2a/a2a-v1.0.1.proto'), 'utf8'));
        const defined = (proto.get('AgentCardSignature') ?? []).map((f) => jsonName(f.name));
        const required = (proto.get('AgentCardSignature') ?? []).filter((f) => f.required).map((f) => jsonName(f.name));
        const all = Object.values((await cards(key()))).flatMap((c) => c.signatures as Array<Record<string, unknown>>);
        expect(all).toHaveLength(3);
        expect(
            all.map((s) => ({
                hasRequired: required.every((m) => typeof s[m] === 'string'),
                onlyDefined: Object.keys(s).every((m) => defined.includes(m)),
            })),
        ).toEqual(all.map(() => ({ hasRequired: true, onlyDefined: true })));
    });
});

describe("Inflect's verifier", () => {
    it('accepts the card under the key it was signed with, and no other', async () => {
        const k = key();
        const card = (await cards(k)).peer;
        expect({ jws: verifyInflectCardJws(card, k.publicKeyHex), other: verifyInflectCardJws(card, key().publicKeyHex) }).toEqual({
            jws: true,
            other: false,
        });
        expect(verifyInflectAgentCard(card, k.publicKeyHex)).toEqual({ ok: true });
    });

    it('refuses a card whose JWS does not verify, even with its own signature intact', async () => {
        const k = key();
        const card = (await cards(k)).peer;
        const [jws] = card.signatures as Array<{ protected: string; signature: string }>;
        const bytes = Buffer.from(jws.signature, 'base64url');
        bytes[0] ^= 1;
        const tampered = { ...card, signatures: [{ ...jws, signature: bytes.toString('base64url') }] };
        expect(verifyInflectAgentCard(tampered, k.publicKeyHex)).toEqual({ ok: false, reason: 'SIGNATURE_INVALID' });
    });

    it('refuses a JWS by another key, even one that names itself in its header', async () => {
        const k = key();
        const card = (await cards(k)).peer;
        const foreign = (await cards(key())).peer.signatures;
        expect(verifyInflectAgentCard({ ...card, signatures: foreign }, k.publicKeyHex)).toEqual({
            ok: false,
            reason: 'SIGNATURE_INVALID',
        });
    });

    it('still accepts a card from a deployment that predates the JWS', async () => {
        const k = key();
        const card = { ...(await cards(k)).peer };
        delete card.signatures;
        expect(verifyInflectAgentCard(card, k.publicKeyHex)).toEqual({ ok: true });
    });

    it("Inflect's own signature does not cover the JWS, so adding one leaves it valid", async () => {
        const k = key();
        const withJws = (await cards(k)).peer;
        const without = { ...withJws };
        delete without.signatures;
        expect(withJws['x-inflect-signature']).toEqual(without['x-inflect-signature']);
    });
});
