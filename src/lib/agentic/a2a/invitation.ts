/**
 * The peer invitation's wire shapes (#3752; owner decisions 2026-11-11). Pure:
 * no I/O, no Prisma.
 *
 * ## The code
 *
 * One string the inviting workspace hands over: its card URL, `#`, then a
 * single-use `iflinv_` secret. The card URL is the inviter's A2A identity; the
 * fragment is never sent by an HTTP client, so pasting the whole string into a
 * browser leaks nothing to the inviter's host. The secret is stored as SHA-256
 * only, as every Inflect bearer is.
 *
 * ## The acceptance
 *
 * The accepting workspace POSTs a small JSON body to the inviter, and signs the
 * exact body bytes with ITS OWN A2A key. The inviter fetches the card the body
 * names and verifies the signature against the key that card names. So the
 * code alone is not enough: a person who intercepted it still cannot make the
 * inviter register a card whose key they do not hold, and the card the
 * acceptance names is the acceptor's own.
 *
 * Where the acceptance is sent is NOT in the code. It is read from the
 * inviter's card as the accepting person reviewed and pinned it: the card's
 * own `url` (its A2A endpoint) plus `/invitations`. A code cannot redirect the
 * acceptance, and its token, anywhere else.
 */
import { createHash, randomBytes, type KeyObject } from 'node:crypto';
import { z } from 'zod';

import { signHexWithSuite, signWithSuite, verifyWithSuite } from '@/lib/security/signature-suite';

import { a2aVerificationKeys, type A2aTrustedKey } from './signer-key';

export const PEER_INVITATION_PREFIX = 'iflinv_';
export const PEER_INVITATION_ACCEPT_VERSION = 'inflect-a2a-invitation-accept/1';
/**
 * The hybrid acceptance (post-quantum step 5, #6090): the same body, signed
 * Ed25519 + ML-DSA-65 by an acceptor whose card key holds both halves. Its
 * signature header is base64url of the 3,373 signature bytes (about 4.5 KB),
 * where version 1's is 128 hex characters.
 */
export const PEER_INVITATION_ACCEPT_VERSION_V2 = 'inflect-a2a-invitation-accept/2';
/** The header carrying the acceptor's signature over the exact body bytes. */
export const PEER_INVITATION_SIGNATURE_HEADER = 'x-inflect-invitation-signature';

/** How long an invitation is good for. A code is a capability, so it expires. */
export const PEER_INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** How old an acceptance may be when it arrives: the signature binds the time. */
export const PEER_INVITATION_ACCEPT_MAX_AGE_MS = 5 * 60 * 1000;

const DISPLAY_PREFIX_CHARS = 14;

export function hashPeerInvitationCode(code: string): string {
    return createHash('sha256').update(code, 'utf8').digest('hex');
}

export function mintPeerInvitationCode(): { code: string; codeHash: string; codePrefix: string } {
    const code = `${PEER_INVITATION_PREFIX}${randomBytes(32).toString('base64url')}`;
    return { code, codeHash: hashPeerInvitationCode(code), codePrefix: code.slice(0, DISPLAY_PREFIX_CHARS) };
}

/** The one string handed to the other workspace. */
export function formatPeerInvitation(cardUrl: string, code: string): string {
    return `${cardUrl}#${code}`;
}

/**
 * Split a pasted invitation into the inviter's card URL and the code. `null`
 * for anything that is not exactly that shape: an https URL with no
 * credentials, and a fragment that is one `iflinv_` code and nothing else.
 */
export function parsePeerInvitation(text: string): { cardUrl: string; code: string } | null {
    const trimmed = text.trim();
    const hash = trimmed.lastIndexOf('#');
    if (hash <= 0) return null;
    const code = trimmed.slice(hash + 1);
    if (!/^iflinv_[A-Za-z0-9_-]{43}$/.test(code)) return null;
    let url: URL;
    try {
        url = new URL(trimmed.slice(0, hash));
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
    return { cardUrl: url.href, code };
}

/** Where an acceptance is sent: the pinned card's own endpoint, plus `/invitations`. */
export function peerInvitationAcceptUrl(cardEndpoint: string): string | null {
    let url: URL;
    try {
        url = new URL(cardEndpoint);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    url.search = '';
    url.hash = '';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/invitations`;
    return url.href;
}

export const PeerInvitationAcceptBodySchema = z
    .object({
        v: z.enum([PEER_INVITATION_ACCEPT_VERSION, PEER_INVITATION_ACCEPT_VERSION_V2]),
        code: z.string().regex(/^iflinv_[A-Za-z0-9_-]{43}$/),
        /** The ACCEPTOR's card URL: who the inviter registers. */
        cardUrl: z.string().url().max(2048),
        /** The bearer the acceptor issued the inviter, sent verbatim back to it. */
        token: z.string().regex(/^iflp_[A-Za-z0-9_-]{20,128}$/),
        issuedAt: z.string().datetime(),
    })
    .strict();

export type PeerInvitationAcceptBody = z.infer<typeof PeerInvitationAcceptBodySchema>;

/** The acceptance version a key signs (#6091): version 2 once it holds an ML-DSA half. */
export function peerInvitationAcceptVersionFor(key: {
    readonly mlDsa: unknown;
}): typeof PEER_INVITATION_ACCEPT_VERSION | typeof PEER_INVITATION_ACCEPT_VERSION_V2 {
    return key.mlDsa ? PEER_INVITATION_ACCEPT_VERSION_V2 : PEER_INVITATION_ACCEPT_VERSION;
}

/**
 * The acceptor's signature over the exact body bytes. An Ed25519-only key
 * signs version 1, hex; a key holding an ML-DSA half (#6091) signs version 2
 * with both halves, base64url — what the inviter's verifier requires of a card
 * that names the half. The body's `v` must be `peerInvitationAcceptVersionFor`
 * the same key; a mismatch throws rather than send an acceptance that is
 * refused.
 */
export function signPeerInvitationAcceptance(
    body: string,
    key: { readonly privateKey: KeyObject; readonly mlDsa: { readonly privateKey: KeyObject } | null },
): string {
    const v = (JSON.parse(body) as { v?: unknown }).v;
    if (v !== peerInvitationAcceptVersionFor(key)) {
        throw new Error('An invitation acceptance is signed in the version its key signs');
    }
    const bytes = Buffer.from(body, 'utf8');
    if (!key.mlDsa) return signHexWithSuite('ed25519', bytes, { ed25519: key.privateKey });
    return signWithSuite('ed25519+ml-dsa-65', bytes, { ed25519: key.privateKey, 'ml-dsa-65': key.mlDsa.privateKey }).toString(
        'base64url',
    );
}

/**
 * Verify an acceptance against the key the acceptor's card names. The suite is
 * the KEY's (#6090): an Ed25519 key accepts a version-1 body with a hex
 * signature, a hybrid key a version-2 body with a base64url hybrid signature,
 * and neither accepts the other's — so an acceptor whose card holds an ML-DSA
 * half cannot be impersonated with its Ed25519 half alone.
 */
export function verifyPeerInvitationAcceptance(body: string, signature: string | null, trustedKey: A2aTrustedKey): boolean {
    if (!signature) return false;
    const keys = a2aVerificationKeys(trustedKey);
    if (!keys) return false;
    let v: unknown;
    try {
        v = (JSON.parse(body) as { v?: unknown })?.v;
    } catch {
        return false;
    }
    const hybrid = keys.suite === 'ed25519+ml-dsa-65';
    if (v !== (hybrid ? PEER_INVITATION_ACCEPT_VERSION_V2 : PEER_INVITATION_ACCEPT_VERSION)) return false;
    let bytes: Buffer;
    if (hybrid) {
        if (!/^[A-Za-z0-9_-]+$/.test(signature)) return false;
        bytes = Buffer.from(signature, 'base64url');
    } else {
        if (!/^[0-9a-f]{128}$/.test(signature)) return false;
        bytes = Buffer.from(signature, 'hex');
    }
    return verifyWithSuite(keys.suite, Buffer.from(body, 'utf8'), bytes, keys.keys);
}

/** The inviter's answer: the bearer it issued the acceptor, nothing else. */
export const PeerInvitationAcceptAnswerSchema = z
    .object({
        v: z.literal(PEER_INVITATION_ACCEPT_VERSION),
        token: z.string().regex(/^iflp_[A-Za-z0-9_-]{20,128}$/),
    })
    .strict();
