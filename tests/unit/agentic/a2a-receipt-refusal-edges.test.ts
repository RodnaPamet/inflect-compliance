/**
 * A2A receipts: the refusals the main suite does not reach. A header that
 * decodes but is not a receipt, a key this side cannot use, a signer other
 * than the one registered, a clock the caller names, and the stored-receipt
 * reads an auditor runs later. Pure — no database, no network.
 */
import { randomUUID } from 'node:crypto';

import {
    a2aBodyDigest,
    canonicalStatement,
    encodeA2aReceiptHeader,
    rawEd25519PublicKeyHex,
    signA2aReceipt,
    storedReceiptVerificationKey,
    verifyA2aReceiptHeader,
    verifyStoredA2aReceipt,
    type A2aReceiptStatement,
} from '@/lib/agentic/a2a/receipt';
import { a2aSigningKeyFromSeed } from '@/lib/agentic/a2a/signing-key';

const key = a2aSigningKeyFromSeed('c'.repeat(64))!;

const BODY = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'message/send', params: { message: { text: 'ping' } } });
const SENDER = 'https://peer.example/card.json';
const RECIPIENT = 'inflect:a2a/t1/p1';

function task(over: Partial<A2aReceiptStatement> = {}): A2aReceiptStatement {
    return {
        v: 'inflect-a2a-receipt/1',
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

const expectTask = { kind: 'TASK' as const, recipient: RECIPIENT, bodyDigest: a2aBodyDigest(BODY) };

/** A version-1 header carrying exactly the JSON given, signed or not. */
function v1Header(value: unknown): string {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe('a header that decodes but is not a receipt', () => {
    it('JSON with no signature in the envelope is malformed', () => {
        const signed = signA2aReceipt(task(), key.privateKey);
        const header = v1Header({ statement: signed.statement });
        expect(verifyA2aReceiptHeader(header, key.publicKeyHex, expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_MALFORMED',
        });
    });

    it('an envelope whose signature is not 64 bytes of hex is malformed', () => {
        const signed = signA2aReceipt(task(), key.privateKey);
        const header = v1Header({ statement: signed.statement, signature: 'ab' });
        expect(verifyA2aReceiptHeader(header, key.publicKeyHex, expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_MALFORMED',
        });
    });

    it('a well-formed envelope around a statement that is not one is malformed, before any key is read', () => {
        const signed = signA2aReceipt(task(), key.privateKey);
        const header = v1Header({ statement: { ...signed.statement, kind: 'GOSSIP' }, signature: signed.signature });
        // A key that could never verify anything: the statement is refused first.
        expect(verifyA2aReceiptHeader(header, 'not a key', expectTask)).toEqual({
            ok: false,
            reason: 'RECEIPT_MALFORMED',
        });
    });
});

describe('the key this side trusts', () => {
    it('key material that is not a key refuses with SIGNER_KEY_INVALID, not as a bad signature', () => {
        const header = encodeA2aReceiptHeader(signA2aReceipt(task(), key.privateKey));
        expect(verifyA2aReceiptHeader(header, 'zz', expectTask)).toEqual({ ok: false, reason: 'SIGNER_KEY_INVALID' });
    });
});

describe('what the receipt says, once its signature holds', () => {
    it('a sender other than the one this side registered is refused', () => {
        const header = encodeA2aReceiptHeader(signA2aReceipt(task(), key.privateKey));
        expect(
            verifyA2aReceiptHeader(header, key.publicKeyHex, { ...expectTask, sender: 'https://other.example/card.json' }),
        ).toEqual({ ok: false, reason: 'SENDER_MISMATCH' });
    });

    it('the registered sender passes', () => {
        const header = encodeA2aReceiptHeader(signA2aReceipt(task(), key.privateKey));
        expect(verifyA2aReceiptHeader(header, key.publicKeyHex, { ...expectTask, sender: SENDER }).ok).toBe(true);
    });

    it('the clock the caller names is the one the skew is measured against', () => {
        const issuedAt = '2026-03-01T12:00:00.000Z';
        const header = encodeA2aReceiptHeader(signA2aReceipt(task({ issuedAt }), key.privateKey));
        // Two minutes after issue: fresh by that clock, though months old by the real one.
        expect(
            verifyA2aReceiptHeader(header, key.publicKeyHex, { ...expectTask, now: new Date('2026-03-01T12:02:00.000Z') }).ok,
        ).toBe(true);
        // An hour after issue by that clock: stale.
        expect(
            verifyA2aReceiptHeader(header, key.publicKeyHex, { ...expectTask, now: new Date('2026-03-01T13:00:00.000Z') }),
        ).toEqual({ ok: false, reason: 'RECEIPT_STALE' });
    });
});

describe('rawEd25519PublicKeyHex', () => {
    it('returns the raw 32 bytes of a registered key', () => {
        expect(rawEd25519PublicKeyHex(key.publicKeyHex)).toBe(key.publicKeyHex);
    });

    it('returns null for material that is not an Ed25519 key', () => {
        expect(rawEd25519PublicKeyHex('not a key')).toBeNull();
        expect(rawEd25519PublicKeyHex('')).toBeNull();
    });
});

describe('verifyStoredA2aReceipt', () => {
    function stored() {
        const signed = signA2aReceipt(task(), key.privateKey);
        return { receiptJson: canonicalStatement(signed.statement), signature: signed.signature, body: BODY };
    }

    it('a stored receipt as kept verifies', () => {
        expect(verifyStoredA2aReceipt(stored(), key.publicKeyHex)).toBe(true);
    });

    it('a kept statement that is JSON but not a statement does not verify', () => {
        expect(verifyStoredA2aReceipt({ ...stored(), receiptJson: '{}' }, key.publicKeyHex)).toBe(false);
        expect(verifyStoredA2aReceipt({ ...stored(), receiptJson: '[1,2]' }, key.publicKeyHex)).toBe(false);
    });

    it('a kept signature that is not hex, or an odd number of digits, does not verify', () => {
        expect(verifyStoredA2aReceipt({ ...stored(), signature: 'xyz' }, key.publicKeyHex)).toBe(false);
        expect(verifyStoredA2aReceipt({ ...stored(), signature: 'abc' }, key.publicKeyHex)).toBe(false);
        expect(verifyStoredA2aReceipt({ ...stored(), signature: '' }, key.publicKeyHex)).toBe(false);
    });

    it('a kept signature in upper case is not the stored spelling and does not verify', () => {
        const s = stored();
        expect(verifyStoredA2aReceipt({ ...s, signature: s.signature.toUpperCase() }, key.publicKeyHex)).toBe(false);
    });

    it('a trusted key that is not a key does not verify, and never throws', () => {
        expect(verifyStoredA2aReceipt(stored(), 'zz')).toBe(false);
    });
});

describe('storedReceiptVerificationKey', () => {
    const FP = 'fp-own-1';
    const own = new Map([[FP, key.publicKeyHex]]);

    it('a direction that is neither INBOUND nor OUTBOUND answers to no key', () => {
        expect(storedReceiptVerificationKey({ direction: 'SIDEWAYS', signerKeyFingerprint: FP }, null, own)).toBeNull();
    });

    it('an OUTBOUND row naming a fingerprint this tenant does not hold answers to no key', () => {
        expect(
            storedReceiptVerificationKey({ direction: 'OUTBOUND', signerKeyFingerprint: 'fp-unknown' }, null, own),
        ).toBeNull();
        expect(storedReceiptVerificationKey({ direction: 'OUTBOUND', signerKeyFingerprint: FP }, null, new Map())).toBeNull();
    });

    it('an OUTBOUND row naming a held fingerprint answers to that key, as Ed25519', () => {
        expect(storedReceiptVerificationKey({ direction: 'OUTBOUND', signerKeyFingerprint: FP }, null, own)).toEqual({
            publicKey: key.publicKeyHex,
            publicKeyMlDsa: null,
        });
    });
});
