/**
 * A2A RECEIPTS — the signed statement each side attaches to every task and
 * every result it sends, and the check the other side runs on it (#3679, step
 * 4b; `docs/a2a-threat-model.md` I1 T, O5 S and "Receipts on both sides").
 *
 * ## The statement
 *
 * `inflect-a2a-receipt/1` names the two parties, the message's own id, what it
 * answers (a RESULT's TASK), the JSON-RPC method a TASK carried, when it was
 * issued, and the SHA-256 of the EXACT body bytes it travels with. It carries no
 * content: the digest binds the body without repeating it, so the statement can
 * be stored, logged by id and shown without carrying another organisation's
 * text or a tenant's data.
 *
 * ## One canonical form, shared with the mediator receipts
 *
 * The signature is Ed25519 over `receiptSignedMessage(statement)` —
 * SHA-256 of the canonical JSON — which is the function `receipt-verification.ts`
 * verifies pipelock receipts with. Reusing it rather than writing a second
 * canonicaliser is the point: two forms that merely look alike drift on the
 * first edit, and the drift would surface as a signature that stops verifying.
 *
 * ## What verification refuses
 *
 * Verification is against the key THIS SIDE registered for the signer — a
 * peer's `PeerAgent.signingPublicKey`, or Inflect's published key — never a key
 * the message names. A signature that verifies is then held to what the
 * receiver expected: the kind, the recipient (so a message signed for one
 * tenant's endpoint cannot be replayed at another's), the sender, the body
 * digest, what a RESULT answers, and the clock. Each refusal has a name, for the
 * audit row; none of them is returned to the other side (pinning rule 7).
 *
 * ## Version 2: the hybrid receipt (post-quantum step 5, #6090)
 *
 * `inflect-a2a-receipt/2` is the same statement signed with Ed25519 AND
 * ML-DSA-65 (`ed25519+ml-dsa-65`), over the same message. A hybrid signature is
 * 3,373 bytes, which the version-1 header (base64url of JSON with a hex
 * signature, capped at 4 KB) cannot carry, so version 2 travels in the SAME
 * header in a compact form (owner decision D7, 2026-12-06):
 *
 *     2.<base64url(canonical statement)>.<base64url(signature bytes)>
 *
 * about 5.2 KB, capped at `A2A_RECEIPT_HEADER_MAX_BYTES_V2`. A version-1 value
 * is base64url and so never contains a dot. The body is still bound by its
 * digest over the exact bytes, so no surface changes how a body is formed.
 *
 * WHICH version is required is the KEY's decision, never the receipt's
 * (`a2aVerificationKeys`): a key with an ML-DSA half accepts only version 2
 * (`RECEIPT_DOWNGRADED` otherwise), and a key without one accepts only version
 * 1 (`RECEIPT_SUITE_UNEXPECTED`). Step 5 teaches every reader; nothing in
 * production signs version 2 until step 6 (#6091).
 *
 * This module is PURE: no I/O, no Prisma.
 */
import { createHash, type KeyObject } from 'node:crypto';
import { z } from 'zod';

import { canonicalJson } from '@/lib/canonical-json';
import { harnessKeyFingerprint } from '@/lib/agentic/harness-contract';
import { ed25519PublicKeyFromMaterial, receiptSignedMessage } from '@/lib/mcp/receipt-verification';
import { signWithSuite, verifyWithSuite } from '@/lib/security/signature-suite';

import { a2aVerificationKeys, halvesOf, type A2aKeyHalves, type A2aSuite, type A2aTrustedKey } from './signer-key';

export const A2A_RECEIPT_VERSION = 'inflect-a2a-receipt/1';

/** The hybrid receipt (#6090): the same statement, signed Ed25519 + ML-DSA-65. */
export const A2A_RECEIPT_VERSION_V2 = 'inflect-a2a-receipt/2';

export type A2aReceiptVersion = typeof A2A_RECEIPT_VERSION | typeof A2A_RECEIPT_VERSION_V2;

/** Each version's suite, and the reverse: one version per suite. */
const VERSION_SUITE: Readonly<Record<A2aReceiptVersion, A2aSuite>> = {
    [A2A_RECEIPT_VERSION]: 'ed25519',
    [A2A_RECEIPT_VERSION_V2]: 'ed25519+ml-dsa-65',
};
const SUITE_VERSION: Readonly<Record<A2aSuite, A2aReceiptVersion>> = {
    ed25519: A2A_RECEIPT_VERSION,
    'ed25519+ml-dsa-65': A2A_RECEIPT_VERSION_V2,
};

/** The receipt version a key signs and accepts. */
export function a2aReceiptVersionFor(suite: A2aSuite): A2aReceiptVersion {
    return SUITE_VERSION[suite];
}

/**
 * How a workspace key signs a receipt (#6091): the statement version and the
 * private keys `signA2aReceipt` takes. Version 2 with both halves once the key
 * holds an ML-DSA half, version 1 with Ed25519 otherwise. The ONE place a
 * signer chooses the version, so no call site can sign a version its key's
 * verifiers refuse.
 */
export function receiptSigningFor(key: {
    readonly privateKey: KeyObject;
    readonly mlDsa: { readonly privateKey: KeyObject; readonly publicKeyHex: string } | null;
}): { readonly v: A2aReceiptVersion; readonly keys: A2aReceiptSigningKeys; readonly signerPublicKeyMlDsa: string | null } {
    return key.mlDsa
        ? {
              v: A2A_RECEIPT_VERSION_V2,
              keys: { ed25519: key.privateKey, mlDsa65: key.mlDsa.privateKey },
              signerPublicKeyMlDsa: key.mlDsa.publicKeyHex,
          }
        : { v: A2A_RECEIPT_VERSION, keys: key.privateKey, signerPublicKeyMlDsa: null };
}

/** The HTTP header a receipt travels in, on the request and on the response. */
export const A2A_RECEIPT_HEADER = 'x-inflect-a2a-receipt';

/** The encoded version-1 header is refused above this, before it is decoded. */
export const A2A_RECEIPT_HEADER_MAX_BYTES = 4096;

/** The encoded version-2 (hybrid) header is refused above this (owner decision D7). */
export const A2A_RECEIPT_HEADER_MAX_BYTES_V2 = 8192;

/** A version-2 header starts with this; a version-1 value (base64url) never contains a dot. */
const V2_HEADER_PREFIX = '2.';

/**
 * How far a receipt's `issuedAt` may sit from the receiver's clock. Bounds how
 * long a captured message stays replayable at an endpoint that has not seen its
 * id, and tolerates ordinary skew between two organisations' hosts.
 */
export const A2A_RECEIPT_MAX_SKEW_MS = 5 * 60 * 1000;

/**
 * The methods a receipt may name. `tasks/list` (#6122) is a pinned peer
 * listing the tasks it started here, `message/stream` and
 * `tasks/resubscribe` (#6123) open a stream, and the four
 * `tasks/pushNotificationConfig/*` (#6123) set, read and remove a task's push
 * configuration; each was added, and no existing name moved, so a receipt a
 * peer already signs reads as it did.
 */
export const A2A_METHODS = [
    'message/send',
    'tasks/get',
    'tasks/list',
    'message/stream',
    'tasks/resubscribe',
    // #6123 PR 2: a pinned peer's push configuration for a task it started.
    'tasks/pushNotificationConfig/set',
    'tasks/pushNotificationConfig/get',
    'tasks/pushNotificationConfig/list',
    'tasks/pushNotificationConfig/delete',
    // #6124 (owner decision 2026-12-06): a pinned peer's own view of this workspace.
    'agent/getAuthenticatedExtendedCard',
] as const;
export type A2aMethod = (typeof A2A_METHODS)[number];

export type A2aReceiptKind = 'TASK' | 'RESULT';

const StatementSchema = z
    .object({
        v: z.enum([A2A_RECEIPT_VERSION, A2A_RECEIPT_VERSION_V2]),
        kind: z.enum(['TASK', 'RESULT']),
        messageId: z.string().min(1).max(128),
        relatesTo: z.string().min(1).max(128).nullable(),
        method: z.enum(A2A_METHODS).nullable(),
        sender: z.string().min(1).max(2048),
        recipient: z.string().min(1).max(2048),
        issuedAt: z.string().datetime(),
        bodyDigest: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict()
    .refine(
        (s) =>
            s.kind === 'TASK'
                ? s.method !== null && s.relatesTo === null
                : s.method === null && s.relatesTo !== null,
        { message: 'a TASK names its method and answers nothing; a RESULT answers one TASK' },
    );

export type A2aReceiptStatement = z.infer<typeof StatementSchema>;

const EnvelopeSchema = z
    .object({
        statement: z.unknown(),
        signature: z.string().regex(/^[0-9a-f]{128}$/),
    })
    .strict();

export interface SignedA2aReceipt {
    readonly statement: A2aReceiptStatement;
    /** Hex: Ed25519 (64 bytes) for version 1, Ed25519 then ML-DSA-65 (3,373 bytes) for version 2. */
    readonly signature: string;
}

/** The private keys a receipt is signed with: an Ed25519 key, or both halves. */
export type A2aReceiptSigningKeys = KeyObject | { readonly ed25519: KeyObject; readonly mlDsa65: KeyObject };

function isKeyPair(keys: A2aReceiptSigningKeys): keys is { readonly ed25519: KeyObject; readonly mlDsa65: KeyObject } {
    return typeof keys === 'object' && keys !== null && 'mlDsa65' in keys && 'ed25519' in keys;
}

/** SHA-256 (hex) of the exact body bytes. The body is never re-serialised first. */
export function a2aBodyDigest(body: string): string {
    return createHash('sha256').update(body, 'utf8').digest('hex');
}

/** The canonical bytes of a statement, as stored on the receipt row. */
export function canonicalStatement(statement: A2aReceiptStatement): string {
    // The form the signature covers, so the row and the signature agree byte
    // for byte: `receiptSignedMessage` hashes exactly `canonicalJson(statement)`.
    return canonicalJson(statement);
}

/**
 * Sign a statement. Its `v` names the suite: version 1 with an Ed25519 key,
 * version 2 with both halves; any other pairing throws, so a statement can
 * never claim a suite its signature does not have.
 */
export function signA2aReceipt(statement: A2aReceiptStatement, keys: A2aReceiptSigningKeys): SignedA2aReceipt {
    const parsed = StatementSchema.parse(statement);
    const suite = VERSION_SUITE[parsed.v];
    const pair = isKeyPair(keys) ? keys : null;
    if ((suite === 'ed25519+ml-dsa-65') !== (pair !== null)) {
        throw new Error(`A ${parsed.v} receipt is signed with ${suite === 'ed25519' ? 'an Ed25519 key' : 'both key halves'}`);
    }
    const privateKeys = pair ? { ed25519: pair.ed25519, 'ml-dsa-65': pair.mlDsa65 } : { ed25519: keys as KeyObject };
    const signature = signWithSuite(suite, receiptSignedMessage(parsed), privateKeys).toString('hex');
    return { statement: parsed, signature };
}

/**
 * The header value. Version 1: base64url(JSON), as it has always been.
 * Version 2: `2.` + base64url(canonical statement) + `.` + base64url(signature).
 */
export function encodeA2aReceiptHeader(receipt: SignedA2aReceipt): string {
    if (receipt.statement.v === A2A_RECEIPT_VERSION_V2) {
        return (
            V2_HEADER_PREFIX +
            Buffer.from(canonicalStatement(receipt.statement), 'utf8').toString('base64url') +
            '.' +
            Buffer.from(receipt.signature, 'hex').toString('base64url')
        );
    }
    return Buffer.from(JSON.stringify({ statement: receipt.statement, signature: receipt.signature }), 'utf8').toString(
        'base64url',
    );
}

/** A header decoded into its statement (unparsed) and signature bytes, or `null` when it is neither form. */
function decodeReceiptHeader(header: string): { version: 1 | 2; statement: unknown; signature: Buffer } | null {
    if (header.startsWith(V2_HEADER_PREFIX)) {
        const parts = header.slice(V2_HEADER_PREFIX.length).split('.');
        if (parts.length !== 2 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return null;
        try {
            return {
                version: 2,
                statement: JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')),
                signature: Buffer.from(parts[1], 'base64url'),
            };
        } catch {
            return null;
        }
    }
    let raw: unknown;
    try {
        raw = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    const envelope = EnvelopeSchema.safeParse(raw);
    if (!envelope.success) return null;
    return { version: 1, statement: envelope.data.statement, signature: Buffer.from(envelope.data.signature, 'hex') };
}

export type A2aReceiptRefusal =
    | 'RECEIPT_MISSING'
    | 'RECEIPT_TOO_LARGE'
    | 'RECEIPT_MALFORMED'
    | 'SIGNER_KEY_INVALID'
    /** A key holding an ML-DSA half was offered a version-1 (Ed25519-only) receipt. */
    | 'RECEIPT_DOWNGRADED'
    /** An Ed25519-only key was offered a version-2 receipt it cannot check. */
    | 'RECEIPT_SUITE_UNEXPECTED'
    | 'SIGNATURE_INVALID'
    | 'KIND_MISMATCH'
    | 'SENDER_MISMATCH'
    | 'RECIPIENT_MISMATCH'
    | 'DIGEST_MISMATCH'
    | 'RELATES_MISMATCH'
    | 'RECEIPT_STALE';

export type A2aReceiptVerdict =
    | { readonly ok: true; readonly receipt: SignedA2aReceipt }
    | { readonly ok: false; readonly reason: A2aReceiptRefusal };

export interface A2aReceiptExpectation {
    readonly kind: A2aReceiptKind;
    /** The signer's identity as THIS side registered it, when it is known. */
    readonly sender?: string;
    readonly recipient: string;
    /** The digest of the body as it arrived, computed by the receiver. */
    readonly bodyDigest: string;
    /** A RESULT must answer exactly this TASK. */
    readonly relatesTo?: string;
    readonly now?: Date;
}

/**
 * Decode and verify a receipt header against the key this side trusts for its
 * signer. The order is cheapest-first and the signature comes before any field
 * it covers is believed: size, shape, key, the suite the KEY requires, the
 * signature, then the expectations.
 */
export function verifyA2aReceiptHeader(
    header: string | null | undefined,
    trustedKey: A2aTrustedKey,
    expect: A2aReceiptExpectation,
): A2aReceiptVerdict {
    if (!header) return { ok: false, reason: 'RECEIPT_MISSING' };
    const bytes = Buffer.byteLength(header, 'utf8');
    if (bytes > A2A_RECEIPT_HEADER_MAX_BYTES_V2) return { ok: false, reason: 'RECEIPT_TOO_LARGE' };
    if (!header.startsWith(V2_HEADER_PREFIX) && bytes > A2A_RECEIPT_HEADER_MAX_BYTES) {
        return { ok: false, reason: 'RECEIPT_TOO_LARGE' };
    }
    const decoded = decodeReceiptHeader(header);
    if (!decoded) return { ok: false, reason: 'RECEIPT_MALFORMED' };
    const statement = StatementSchema.safeParse(decoded.statement);
    if (!statement.success) return { ok: false, reason: 'RECEIPT_MALFORMED' };
    // The header's form and the statement's version must agree.
    if ((decoded.version === 2) !== (statement.data.v === A2A_RECEIPT_VERSION_V2)) {
        return { ok: false, reason: 'RECEIPT_MALFORMED' };
    }

    const keys = a2aVerificationKeys(trustedKey);
    if (!keys) return { ok: false, reason: 'SIGNER_KEY_INVALID' };
    const offered = VERSION_SUITE[statement.data.v];
    if (offered !== keys.suite) {
        return { ok: false, reason: keys.suite === 'ed25519' ? 'RECEIPT_SUITE_UNEXPECTED' : 'RECEIPT_DOWNGRADED' };
    }

    if (!verifyWithSuite(keys.suite, receiptSignedMessage(statement.data), decoded.signature, keys.keys)) {
        return { ok: false, reason: 'SIGNATURE_INVALID' };
    }

    const s = statement.data;
    if (s.kind !== expect.kind) return { ok: false, reason: 'KIND_MISMATCH' };
    if (expect.sender !== undefined && s.sender !== expect.sender) return { ok: false, reason: 'SENDER_MISMATCH' };
    if (s.recipient !== expect.recipient) return { ok: false, reason: 'RECIPIENT_MISMATCH' };
    if (s.bodyDigest !== expect.bodyDigest) return { ok: false, reason: 'DIGEST_MISMATCH' };
    if (expect.relatesTo !== undefined && s.relatesTo !== expect.relatesTo) {
        return { ok: false, reason: 'RELATES_MISMATCH' };
    }
    const now = (expect.now ?? new Date()).getTime();
    if (Math.abs(now - new Date(s.issuedAt).getTime()) > A2A_RECEIPT_MAX_SKEW_MS) {
        return { ok: false, reason: 'RECEIPT_STALE' };
    }
    return { ok: true, receipt: { statement: s, signature: decoded.signature.toString('hex') } };
}

/**
 * An Ed25519 public key in its one stored spelling: the raw 32 bytes, hex.
 * Peers may register a key hex or base64; a receipt row keeps it one way.
 */
export function rawEd25519PublicKeyHex(material: string): string | null {
    const key = ed25519PublicKeyFromMaterial(material);
    if (!key) return null;
    const spki = key.export({ type: 'spki', format: 'der' });
    return Buffer.from(spki.subarray(spki.length - 32)).toString('hex');
}

/**
 * Re-verify a STORED receipt: the statement as kept, its signature, and the
 * body as kept against the statement's digest. What an auditor runs months
 * later; no clock, because the receipt is old by then.
 *
 * `expectedFingerprint`, when given, is the key id the row names: the key must
 * hash to it, so a row cannot vouch for itself with a key it chose. A receipt
 * signed before a rotation passes with the RETIRED key it names.
 */
export function verifyStoredA2aReceipt(
    stored: { receiptJson: string; signature: string; body: string },
    trustedKey: A2aTrustedKey,
    expectedFingerprint?: string,
): boolean {
    const { publicKey } = halvesOf(trustedKey);
    if (expectedFingerprint !== undefined && harnessKeyFingerprint(publicKey) !== expectedFingerprint) {
        return false;
    }
    let statement: unknown;
    try {
        statement = JSON.parse(stored.receiptJson);
    } catch {
        return false;
    }
    const parsed = StatementSchema.safeParse(statement);
    if (!parsed.success) return false;
    const keys = a2aVerificationKeys(trustedKey);
    if (!keys || VERSION_SUITE[parsed.data.v] !== keys.suite) return false;
    if (typeof stored.signature !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(stored.signature)) return false;
    if (!verifyWithSuite(keys.suite, receiptSignedMessage(parsed.data), Buffer.from(stored.signature, 'hex'), keys.keys)) {
        return false;
    }
    return parsed.data.bodyDigest === a2aBodyDigest(stored.body);
}

/**
 * The public key a STORED receipt is re-verified under, chosen by the key id
 * the row names and never by a key the row supplies for itself:
 *
 *   INBOUND   the peer's registered key, when the row names its fingerprint
 *             (a peer's fingerprint is immutable);
 *   OUTBOUND  the tenant's own signing key with that fingerprint, in force OR
 *             retired, so a receipt signed before a rotation verifies after it.
 *
 * `null` means no key with that id is held here: "cannot check here", not
 * "forged". One answer for every reader (the receipts list, and the scheduled
 * ASI07 check), so the two cannot disagree about which key a row answers to.
 *
 * THE ML-DSA HALF (#6090). A row records the half its receipt was verified or
 * signed with (`signerPublicKeyMlDsa`), NULL for a version-1 receipt. A row
 * with no half is checked as Ed25519, whatever the key holds now: it was
 * accepted before the key gained its half, and a stored row is write-once
 * after that check. A row WITH a half answers only to a held key whose own half
 * is that one (a half is never replaced, so this holds for good), and is then
 * checked as hybrid; a held key with another half, or none, is "cannot check".
 */
export function storedReceiptVerificationKey(
    row: { direction: string; signerKeyFingerprint: string; signerPublicKeyMlDsa?: string | null },
    peer: { signingPublicKey: string; signingKeyFingerprint: string; signingPublicKeyMlDsa?: string | null } | null,
    ownKeysByFingerprint: ReadonlyMap<string, A2aTrustedKey>,
): A2aKeyHalves | null {
    let held: A2aKeyHalves | null = null;
    if (row.direction === 'INBOUND') {
        held =
            peer && row.signerKeyFingerprint === peer.signingKeyFingerprint
                ? { publicKey: peer.signingPublicKey, publicKeyMlDsa: peer.signingPublicKeyMlDsa ?? null }
                : null;
    } else if (row.direction === 'OUTBOUND') {
        const own = ownKeysByFingerprint.get(row.signerKeyFingerprint);
        held = own === undefined ? null : halvesOf(own);
    }
    if (!held) return null;
    const rowHalf = row.signerPublicKeyMlDsa ?? null;
    if (rowHalf === null) return { publicKey: held.publicKey, publicKeyMlDsa: null };
    return held.publicKeyMlDsa === rowHalf ? held : null;
}
