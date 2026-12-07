/**
 * POST-QUANTUM STEP 5 (#6090): every A2A READER accepts the hybrid suite
 * (Ed25519 + ML-DSA-65), and a key that holds an ML-DSA half never accepts an
 * Ed25519-only signature. Pure: no database, no network.
 *
 * What is signed hybrid here is signed by the tests (`tests/helpers/a2a-hybrid`)
 * and by `signA2aReceipt` given both halves; no production path signs hybrid
 * until step 6 (#6091).
 */
import { randomUUID } from 'node:crypto';

import {
    A2A_RECEIPT_HEADER_MAX_BYTES,
    A2A_RECEIPT_HEADER_MAX_BYTES_V2,
    A2A_RECEIPT_VERSION,
    A2A_RECEIPT_VERSION_V2,
    a2aBodyDigest,
    canonicalStatement,
    encodeA2aReceiptHeader,
    signA2aReceipt,
    storedReceiptVerificationKey,
    verifyA2aReceiptHeader,
    verifyStoredA2aReceipt,
    type A2aReceiptStatement,
} from '@/lib/agentic/a2a/receipt';
import { a2aMlDsaKeyFromSeed, a2aSigningKeyFromSeed } from '@/lib/agentic/a2a/signing-key';
import { a2aSuiteOf, a2aVerificationKeys } from '@/lib/agentic/a2a/signer-key';
import { buildInflectAgentCard, cardSigningKey, verifyInflectAgentCard } from '@/lib/agentic/a2a/own-card';
import {
    PEER_INVITATION_ACCEPT_VERSION,
    PEER_INVITATION_ACCEPT_VERSION_V2,
    PeerInvitationAcceptBodySchema,
    signPeerInvitationAcceptance,
    verifyPeerInvitationAcceptance,
} from '@/lib/agentic/a2a/invitation';
import { newHybridKey, signAcceptanceHybrid, signCardHybrid } from '../../helpers/a2a-hybrid';
import { signHexWithSuite } from '@/lib/security/signature-suite';

const hybrid = newHybridKey('1'.repeat(64), '2'.repeat(64));
const edOnly = a2aSigningKeyFromSeed('3'.repeat(64))!;

const BODY = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { text: 'hi' } } });
const SENDER = 'https://peer.example/card.json';
const RECIPIENT = 'https://inflect.example/api/a2a/acme/agent-card.json';
const expectTask = { kind: 'TASK' as const, sender: SENDER, recipient: RECIPIENT, bodyDigest: a2aBodyDigest(BODY) };

function task(v: A2aReceiptStatement['v'], over: Partial<A2aReceiptStatement> = {}): A2aReceiptStatement {
    return {
        v,
        kind: 'TASK',
        messageId: randomUUID(),
        relatesTo: null,
        method: 'message/send',
        sender: SENDER,
        recipient: RECIPIENT,
        issuedAt: new Date().toISOString(),
        bodyDigest: a2aBodyDigest(BODY),
        ...over,
    };
}

describe('the ML-DSA-65 half from its seed', () => {
    it('is deterministic, raw 1,952 bytes, and refuses anything that is not a 32-byte hex seed', () => {
        const a = a2aMlDsaKeyFromSeed('2'.repeat(64))!;
        expect(a.publicKeyHex).toBe(hybrid.ml.publicKeyHex);
        expect(a.publicKeyHex).toMatch(/^[0-9a-f]{3904}$/);
        expect(a.privateKey.asymmetricKeyType).toBe('ml-dsa-65');
        for (const bad of ['', '2'.repeat(63), 'z'.repeat(64), '2'.repeat(66)]) expect(a2aMlDsaKeyFromSeed(bad)).toBeNull();
    });
});

describe('which suite a key requires', () => {
    it('is Ed25519 for a key without a half and the hybrid for one with a half; a damaged half is no key at all', () => {
        expect(a2aSuiteOf(edOnly.publicKeyHex)).toBe('ed25519');
        expect(a2aSuiteOf({ publicKey: edOnly.publicKeyHex, publicKeyMlDsa: null })).toBe('ed25519');
        expect(a2aVerificationKeys(hybrid.halves)?.suite).toBe('ed25519+ml-dsa-65');
        // A half that does not parse never falls back to "Ed25519 only".
        expect(a2aVerificationKeys({ publicKey: hybrid.halves.publicKey, publicKeyMlDsa: 'ab' })).toBeNull();
    });
});

describe('receipt version 2', () => {
    it('round-trips in the compact header, under the 8 KB cap and over the 4 KB one', () => {
        const signed = signA2aReceipt(task(A2A_RECEIPT_VERSION_V2), hybrid.signing);
        const header = encodeA2aReceiptHeader(signed);
        expect(header.startsWith('2.')).toBe(true);
        const bytes = Buffer.byteLength(header);
        expect(bytes).toBeGreaterThan(A2A_RECEIPT_HEADER_MAX_BYTES);
        expect(bytes).toBeLessThanOrEqual(A2A_RECEIPT_HEADER_MAX_BYTES_V2);
        const v = verifyA2aReceiptHeader(header, hybrid.halves, expectTask);
        expect(v.ok).toBe(true);
        if (v.ok) expect(v.receipt.signature).toHaveLength(3373 * 2);
    });

    it('a version-1 receipt is refused by a key that holds an ML-DSA half (no downgrade)', () => {
        const header = encodeA2aReceiptHeader(signA2aReceipt(task(A2A_RECEIPT_VERSION), hybrid.ed.privateKey));
        // The same Ed25519 half verifies it alone, so only the rule refuses it.
        expect(verifyA2aReceiptHeader(header, hybrid.halves.publicKey, expectTask).ok).toBe(true);
        expect(verifyA2aReceiptHeader(header, hybrid.halves, expectTask)).toEqual({ ok: false, reason: 'RECEIPT_DOWNGRADED' });
    });

    it('a version-2 receipt is refused by an Ed25519-only key', () => {
        const header = encodeA2aReceiptHeader(signA2aReceipt(task(A2A_RECEIPT_VERSION_V2), hybrid.signing));
        expect(verifyA2aReceiptHeader(header, hybrid.halves.publicKey, expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_SUITE_UNEXPECTED',
        });
    });

    it('fails when either half of the signature is wrong, or the ML-DSA half is another key', () => {
        const signed = signA2aReceipt(task(A2A_RECEIPT_VERSION_V2), hybrid.signing);
        for (const at of [10, 64 + 10]) {
            const sig = Buffer.from(signed.signature, 'hex');
            sig[at] ^= 0xff;
            const header = encodeA2aReceiptHeader({ ...signed, signature: sig.toString('hex') });
            expect(verifyA2aReceiptHeader(header, hybrid.halves, expectTask)).toEqual({ ok: false, reason: 'SIGNATURE_INVALID' });
        }
        const otherHalf = a2aMlDsaKeyFromSeed('4'.repeat(64))!.publicKeyHex;
        expect(
            verifyA2aReceiptHeader(encodeA2aReceiptHeader(signed), { publicKey: hybrid.halves.publicKey, publicKeyMlDsa: otherHalf }, expectTask),
        ).toEqual({ ok: false, reason: 'SIGNATURE_INVALID' });
    });

    it('refuses a header whose form and statement version disagree, a malformed compact form, and one past the cap', () => {
        const v2 = signA2aReceipt(task(A2A_RECEIPT_VERSION_V2), hybrid.signing);
        const statementPart = Buffer.from(canonicalStatement(v2.statement)).toString('base64url');
        const sigPart = Buffer.from(v2.signature, 'hex').toString('base64url');
        // A v2 statement in the v1 (JSON) form.
        const asV1 = Buffer.from(JSON.stringify({ statement: v2.statement, signature: 'a'.repeat(128) })).toString('base64url');
        expect(verifyA2aReceiptHeader(asV1, hybrid.halves, expectTask)).toEqual({ ok: false, reason: 'RECEIPT_MALFORMED' });
        // A v1 statement in the compact form.
        const v1Statement = Buffer.from(canonicalStatement(task(A2A_RECEIPT_VERSION))).toString('base64url');
        expect(verifyA2aReceiptHeader(`2.${v1Statement}.${sigPart}`, hybrid.halves, expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_MALFORMED',
        });
        for (const bad of [`2.${statementPart}`, `2.${statementPart}.${sigPart}.x`, `2.${statementPart}.${sigPart}=`]) {
            expect(verifyA2aReceiptHeader(bad, hybrid.halves, expectTask)).toEqual({ ok: false, reason: 'RECEIPT_MALFORMED' });
        }
        expect(verifyA2aReceiptHeader(`2.${'A'.repeat(A2A_RECEIPT_HEADER_MAX_BYTES_V2)}`, hybrid.halves, expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_TOO_LARGE',
        });
        // The version-1 form keeps its own 4 KB cap.
        expect(verifyA2aReceiptHeader('A'.repeat(A2A_RECEIPT_HEADER_MAX_BYTES + 1), edOnly.publicKeyHex, expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_TOO_LARGE',
        });
    });

    it('signing refuses a statement whose version does not match the keys it is given', () => {
        expect(() => signA2aReceipt(task(A2A_RECEIPT_VERSION_V2), hybrid.ed.privateKey)).toThrow();
        expect(() => signA2aReceipt(task(A2A_RECEIPT_VERSION), hybrid.signing)).toThrow();
    });
});

describe('a stored receipt', () => {
    const v2 = signA2aReceipt(task(A2A_RECEIPT_VERSION_V2), hybrid.signing);
    const stored = { receiptJson: canonicalStatement(v2.statement), signature: v2.signature, body: BODY };

    it('re-verifies under the hybrid key, and not under its Ed25519 half alone', () => {
        expect(verifyStoredA2aReceipt(stored, hybrid.halves, hybrid.ed.fingerprint)).toBe(true);
        expect(verifyStoredA2aReceipt(stored, hybrid.halves.publicKey, hybrid.ed.fingerprint)).toBe(false);
        expect(verifyStoredA2aReceipt({ ...stored, body: `${BODY} ` }, hybrid.halves)).toBe(false);
    });

    it('answers to the key its row names: a row without a half is Ed25519 even after the key gained one', () => {
        const peer = {
            signingPublicKey: hybrid.halves.publicKey,
            signingKeyFingerprint: hybrid.ed.fingerprint,
            signingPublicKeyMlDsa: hybrid.halves.publicKeyMlDsa,
        };
        const own = new Map();
        // A version-1 receipt kept before the peer gained its half.
        expect(
            storedReceiptVerificationKey(
                { direction: 'INBOUND', signerKeyFingerprint: hybrid.ed.fingerprint, signerPublicKeyMlDsa: null },
                peer,
                own,
            ),
        ).toEqual({ publicKey: hybrid.halves.publicKey, publicKeyMlDsa: null });
        // A version-2 receipt answers only to a held key with the same half.
        expect(
            storedReceiptVerificationKey(
                { direction: 'INBOUND', signerKeyFingerprint: hybrid.ed.fingerprint, signerPublicKeyMlDsa: hybrid.halves.publicKeyMlDsa },
                peer,
                own,
            ),
        ).toEqual(hybrid.halves);
        expect(
            storedReceiptVerificationKey(
                { direction: 'INBOUND', signerKeyFingerprint: hybrid.ed.fingerprint, signerPublicKeyMlDsa: hybrid.halves.publicKeyMlDsa },
                { ...peer, signingPublicKeyMlDsa: null },
                own,
            ),
        ).toBeNull();
        expect(
            storedReceiptVerificationKey(
                { direction: 'OUTBOUND', signerKeyFingerprint: hybrid.ed.fingerprint, signerPublicKeyMlDsa: hybrid.halves.publicKeyMlDsa },
                null,
                new Map([[hybrid.ed.fingerprint, hybrid.halves]]),
            ),
        ).toEqual(hybrid.halves);
    });
});

describe('a hybrid agent card', () => {
    function unsignedCard(withHalf: boolean) {
        const card = buildInflectAgentCard({
            origin: 'https://inflect.example',
            tenantSlug: 'acme',
            current: { publicKeyHex: hybrid.ed.publicKeyHex, fingerprint: hybrid.ed.fingerprint },
            previous: null,
            now: new Date('2026-12-06T12:00:00Z'),
        });
        if (!withHalf) return card as unknown as Record<string, unknown>;
        return {
            ...card,
            'x-inflect': {
                ...card['x-inflect'],
                signingKeys: card['x-inflect'].signingKeys.map((k) => ({ ...k, publicKeyMlDsa: hybrid.ml.publicKeyHex })),
            },
        } as unknown as Record<string, unknown>;
    }

    it('verifies with both halves, and its CURRENT key comes back with both', () => {
        const card = signCardHybrid(unsignedCard(true), hybrid);
        expect(verifyInflectAgentCard(card, hybrid.halves)).toEqual({ ok: true });
        expect(cardSigningKey(card)).toEqual({ ...hybrid.halves, fingerprint: hybrid.ed.fingerprint });
    });

    it('is refused when the CURRENT key names a half and the card is signed with Ed25519 alone', () => {
        const card = signCardHybrid(unsignedCard(true), hybrid, { edOnly: true, jws: 'ed-only' });
        expect(verifyInflectAgentCard(card, hybrid.halves)).toEqual({ ok: false, reason: 'SIGNATURE_INVALID' });
        expect(cardSigningKey(card)).toBeNull();
    });

    it('is refused when its JWS lacks the ML-DSA-65 entry', () => {
        const card = signCardHybrid(unsignedCard(true), hybrid, { jws: 'ed-only' });
        expect(verifyInflectAgentCard(card, hybrid.halves)).toEqual({ ok: false, reason: 'SIGNATURE_INVALID' });
    });

    it('is refused by a verifier holding no half, and its half must be the one the card names', () => {
        const card = signCardHybrid(unsignedCard(true), hybrid);
        expect(verifyInflectAgentCard(card, hybrid.halves.publicKey)).toEqual({ ok: false, reason: 'KEY_NOT_NAMED' });
        const other = a2aMlDsaKeyFromSeed('5'.repeat(64))!.publicKeyHex;
        expect(verifyInflectAgentCard(card, { publicKey: hybrid.halves.publicKey, publicKeyMlDsa: other })).toEqual({
            ok: false,
            reason: 'KEY_NOT_NAMED',
        });
    });

    it('an Ed25519 card still verifies as before', () => {
        const card = signCardHybrid(unsignedCard(false), hybrid, { edOnly: true, jws: 'ed-only' });
        expect(verifyInflectAgentCard(card, hybrid.halves.publicKey)).toEqual({ ok: true });
        expect(cardSigningKey(card)).toEqual({ publicKey: hybrid.halves.publicKey, publicKeyMlDsa: null, fingerprint: hybrid.ed.fingerprint });
    });
});

describe('an invitation acceptance', () => {
    const body = (v: string) =>
        JSON.stringify({
            v,
            code: `iflinv_${'a'.repeat(43)}`,
            cardUrl: RECIPIENT,
            token: `iflp_${'b'.repeat(40)}`,
            issuedAt: new Date().toISOString(),
        });

    it('version 2 is accepted from a hybrid card key, and the body schema reads it', () => {
        const b = body(PEER_INVITATION_ACCEPT_VERSION_V2);
        expect(PeerInvitationAcceptBodySchema.safeParse(JSON.parse(b)).success).toBe(true);
        expect(verifyPeerInvitationAcceptance(b, signAcceptanceHybrid(b, hybrid), hybrid.halves)).toBe(true);
    });

    it('version 1 is refused from a hybrid card key, and version 2 from an Ed25519 one', () => {
        const v1 = body(PEER_INVITATION_ACCEPT_VERSION);
        const edSigner = { privateKey: hybrid.ed.privateKey, mlDsa: null };
        expect(verifyPeerInvitationAcceptance(v1, signPeerInvitationAcceptance(v1, edSigner), hybrid.halves.publicKey)).toBe(true);
        expect(verifyPeerInvitationAcceptance(v1, signPeerInvitationAcceptance(v1, edSigner), hybrid.halves)).toBe(false);
        const v2 = body(PEER_INVITATION_ACCEPT_VERSION_V2);
        expect(verifyPeerInvitationAcceptance(v2, signAcceptanceHybrid(v2, hybrid), hybrid.halves.publicKey)).toBe(false);
        // A version-2 body with an Ed25519 signature, against the hybrid key.
        expect(
            verifyPeerInvitationAcceptance(v2, signHexWithSuite('ed25519', Buffer.from(v2, 'utf8'), { ed25519: hybrid.ed.privateKey }), hybrid.halves),
        ).toBe(false);
    });
});
