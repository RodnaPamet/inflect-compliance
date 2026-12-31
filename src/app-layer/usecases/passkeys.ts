/**
 * Passkeys as a second factor, beside the authenticator app.
 *
 * - startPasskeyEnrollment / finishPasskeyEnrollment: add one
 * - startPasskeyChallenge / verifyPasskeyChallenge: answer the sign-in
 *   challenge with one
 * - passkey-phone.ts: both of these on the person's phone, by a QR code
 * - listPasskeys / removePasskey: one's own, on the MFA page
 *
 * A passkey belongs to one person in one workspace, as the authenticator app
 * does, and a pass counts for that workspace and the session that gave it. The
 * person unlocks it on their device (a fingerprint, a face or a PIN) every
 * time: user verification is required, so holding the device is not enough.
 *
 * WebAuthn itself is `@simplewebauthn/server`. What is ours is what surrounds
 * it: which host (`passkey-host.ts`), which challenge (`passkey-challenge.ts`),
 * whose session, and who may add or remove one (`mfa-enrollment.ts`).
 */
import { createHash } from 'crypto';
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
    type AuthenticatorTransport,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server';
import { prisma } from '@/lib/prisma';
import { badRequest, conflict, forbidden, notFound } from '@/lib/errors/types';
import { keepPasskeyChallenge, spendPasskeyChallenge } from '@/lib/auth/passkey-challenge';
import type { PasskeyHost } from '@/lib/auth/passkey-host';
import { recordMfaEnrolled } from '@/lib/observability/business-metrics';
import { logger } from '@/lib/observability/logger';
import { logEvent } from '../events/audit';
import type { PasskeyAssertion, PasskeyAttestation } from '../schemas/mfa.schemas';
import type { RequestContext } from '../types';
import {
    isLiveSessionOf,
    NO_LIVE_SESSION_MESSAGE,
    recordChallengeFailed,
    recordChallengePassed,
    type MfaChallengeResult,
} from './mfa-challenge';
import {
    assertMayAddSecondFactor,
    assertMayRemoveSecondFactor,
    countAsThisSessionsPass,
    mfaAccessDetails,
    removeOwnSecondFactor,
} from './mfa-enrollment';

/** How many passkeys one person may hold in one workspace. */
export const MAX_PASSKEYS_PER_WORKSPACE = 10;

/** `signCount` is a 32-bit unsigned counter on the wire and an `Int` here. */
const MAX_SIGN_COUNT = 2_147_483_647;

/** A refusal reason: this address cannot use passkeys at all. */
export const PASSKEYS_NOT_AVAILABLE_HERE = 'PASSKEYS_NOT_AVAILABLE_HERE' as const;
/** A refusal reason: the person has no passkey that may be asked for on this address. */
export const NO_PASSKEY_ON_THIS_ADDRESS = 'NO_PASSKEY_ON_THIS_ADDRESS' as const;

export interface PasskeySummary {
    id: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    /** Backed up to its provider's account, so it survives a lost device. */
    synced: boolean;
    /** The host it was made on. */
    madeOn: string;
    /** Whether it may be asked for on the host the request came to: made there, or on another of this deployment's hosts. */
    usableHere: boolean;
}

export function assertPasskeysAvailable(host: PasskeyHost | null): asserts host is PasskeyHost {
    if (!host) {
        throw badRequest('Passkeys cannot be used on this address. Use an authenticator app.', {
            reason: PASSKEYS_NOT_AVAILABLE_HERE,
        });
    }
}

/**
 * The id a passkey is filed under on the person's device. One per person AND
 * workspace: a device keeps one passkey per id and host, so a shared id would
 * let the second workspace's passkey replace the first's.
 */
function deviceUserId(userId: string, tenantId: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(createHash('sha256').update(`inflect-passkey:${tenantId}:${userId}`).digest());
}

// ─── Add ────────────────────────────────────────────────────────────

/** The options for making one, for a browser here or on the person's phone (`passkey-phone.ts`). */
export async function passkeyCreationOptions(
    person: { userId: string; tenantId: string },
    rpId: string,
    productName: string,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const [user, tenant, existing] = await Promise.all([
        prisma.user.findUniqueOrThrow({ where: { id: person.userId }, select: { email: true } }),
        prisma.tenant.findUniqueOrThrow({ where: { id: person.tenantId }, select: { name: true } }),
        prisma.userPasskey.findMany({
            where: { userId: person.userId, tenantId: person.tenantId },
            select: { credentialId: true, transports: true, rpId: true },
            take: MAX_PASSKEYS_PER_WORKSPACE,
        }),
    ]);
    if (existing.length >= MAX_PASSKEYS_PER_WORKSPACE) {
        throw conflict(`You already have ${MAX_PASSKEYS_PER_WORKSPACE} passkeys here. Remove one first.`);
    }

    const label = `${user.email} (${tenant.name})`;
    return generateRegistrationOptions({
        rpName: productName,
        rpID: rpId,
        userName: label,
        userDisplayName: label,
        userID: deviceUserId(person.userId, person.tenantId),
        attestationType: 'none',
        excludeCredentials: existing.filter((p) => p.rpId === rpId).map(descriptorOf),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
}

/** What the browser needs to make a passkey. */
export async function startPasskeyEnrollment(
    ctx: RequestContext,
    args: { host: PasskeyHost | null; sessionId: string | null; productName: string },
): Promise<PublicKeyCredentialCreationOptionsJSON> {
    await assertMayAddSecondFactor(ctx);
    assertPasskeysAvailable(args.host);
    const sessionId = await assertLiveSession(ctx.userId, args.sessionId);

    const options = await passkeyCreationOptions(ctx, args.host.rpId, args.productName);
    await keepPasskeyChallenge(
        { purpose: 'enroll', userId: ctx.userId, tenantId: ctx.tenantId, sessionId, rpId: args.host.rpId },
        options.challenge,
    );
    return options;
}

/**
 * Check what the browser made and keep its public half. It counts as this
 * session's pass, as the code that completes an authenticator app does.
 */
export async function finishPasskeyEnrollment(
    ctx: RequestContext,
    args: { host: PasskeyHost | null; sessionId: string | null; response: PasskeyAttestation },
): Promise<{ success: boolean; passkeyId?: string }> {
    await assertMayAddSecondFactor(ctx);
    assertPasskeysAvailable(args.host);
    const host = args.host;
    const sessionId = await assertLiveSession(ctx.userId, args.sessionId);

    const made = await checkNewPasskey(ctx.userId, host, args.response, (challenge) =>
        spendPasskeyChallenge(
            { purpose: 'enroll', userId: ctx.userId, tenantId: ctx.tenantId, sessionId, rpId: host.rpId },
            challenge,
        ),
    );
    if (!made) return { success: false };
    return { success: true, passkeyId: await keepNewPasskey(ctx, host.rpId, made) };
}

/** The public half of a passkey just made: what `UserPasskey` keeps of it. */
export interface NewPasskey {
    credentialId: string;
    publicKey: string;
    signCount: number;
    transports: string[];
    synced: boolean;
}

/** Check what a browser made. Null when it is refused. */
export async function checkNewPasskey(
    userId: string,
    host: PasskeyHost,
    response: PasskeyAttestation,
    expectedChallenge: (challenge: string) => Promise<boolean>,
): Promise<NewPasskey | null> {
    const made = await verified(userId, () =>
        verifyRegistrationResponse({
            response: withTransports(response),
            expectedChallenge,
            expectedOrigin: host.origins,
            expectedRPID: host.rpId,
            requireUserVerification: true,
        }),
    );
    if (!made?.verified || !made.registrationInfo) return null;
    const { credential, credentialBackedUp } = made.registrationInfo;
    return {
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        signCount: Math.min(credential.counter, MAX_SIGN_COUNT),
        transports: credential.transports ?? [],
        synced: credentialBackedUp,
    };
}

/** Add a checked passkey to the caller's account; it counts as this session's pass. */
export async function keepNewPasskey(ctx: RequestContext, rpId: string, made: NewPasskey): Promise<string> {
    const passkey = await prisma.userPasskey
        .create({
            data: { userId: ctx.userId, tenantId: ctx.tenantId, rpId, ...made },
            select: { id: true },
        })
        .catch((err: unknown) => {
            if ((err as { code?: unknown } | null)?.code === 'P2002') {
                throw conflict('That passkey has already been added.');
            }
            throw err;
        });

    await countAsThisSessionsPass(ctx);
    recordMfaEnrolled({ method: 'webauthn' });
    await logEvent(prisma, ctx, {
        action: 'MFA_ENROLLED',
        entityType: 'UserPasskey',
        entityId: passkey.id,
        details: 'Added a passkey for MFA',
        detailsJson: mfaAccessDetails(ctx.userId, 'passkey_added'),
    });
    return passkey.id;
}

// ─── Answer the challenge ───────────────────────────────────────────

/**
 * The options for using one on a page of `host`, for a browser here or on the
 * person's phone (`passkey-phone.ts`).
 */
export async function passkeyRequestOptions(
    person: { userId: string; tenantId: string },
    host: PasskeyHost,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const held = await prisma.userPasskey.findMany({
        where: { userId: person.userId, tenantId: person.tenantId, rpId: { in: rpIdsOf(host) } },
        select: { credentialId: true, transports: true, rpId: true },
        orderBy: { createdAt: 'desc' },
        take: MAX_PASSKEYS_PER_WORKSPACE,
    });
    // A browser is asked for the passkeys of ONE host: this one's when the
    // person has any, because every browser offers those, else the host their
    // newest was made on.
    const rpId = held.some((p) => p.rpId === host.rpId) ? host.rpId : held[0]?.rpId;
    const passkeys = held.filter((p) => p.rpId === rpId);
    if (rpId === undefined) {
        throw badRequest('You have no passkey that works on this address.', {
            reason: NO_PASSKEY_ON_THIS_ADDRESS,
        });
    }

    return generateAuthenticationOptions({
        rpID: rpId,
        allowCredentials: passkeys.map(descriptorOf),
        userVerification: 'required',
    });
}

/** What the browser needs to ask for one of the person's passkeys. */
export async function startPasskeyChallenge(args: {
    userId: string;
    tenantId: string;
    sessionId: string | null;
    host: PasskeyHost | null;
}): Promise<PublicKeyCredentialRequestOptionsJSON> {
    assertPasskeysAvailable(args.host);
    const sessionId = await assertLiveSession(args.userId, args.sessionId);

    const options = await passkeyRequestOptions(args, args.host);
    // Kept for the page's own host, whichever host's passkey is asked for.
    await keepPasskeyChallenge(
        { purpose: 'challenge', userId: args.userId, tenantId: args.tenantId, sessionId, rpId: args.host.rpId },
        options.challenge,
    );
    return options;
}

/**
 * Check the answer. On success the pass is bound to this session, exactly as a
 * correct code's is (`mfa-challenge.ts`).
 */
export async function verifyPasskeyChallenge(args: {
    userId: string;
    tenantId: string;
    sessionId: string | null;
    host: PasskeyHost | null;
    response: PasskeyAssertion;
    remaining: number;
}): Promise<MfaChallengeResult> {
    assertPasskeysAvailable(args.host);
    const host = args.host;
    const { userId, tenantId, sessionId, remaining } = args;
    if (!sessionId || !(await isLiveSessionOf(userId, sessionId))) {
        logger.warn('mfa challenge refused: no live session to bind the pass to', { component: 'mfa', userId });
        return { success: false, message: NO_LIVE_SESSION_MESSAGE, remaining };
    }

    const passkeyId = await checkPasskeyAnswer(args, host, args.response, (challenge) =>
        spendPasskeyChallenge({ purpose: 'challenge', userId, tenantId, sessionId, rpId: host.rpId }, challenge),
    );
    if (!passkeyId) {
        await recordChallengeFailed(userId, tenantId, `MFA passkey challenge failed. ${remaining} attempts remaining.`);
        return { success: false, message: 'That passkey was not accepted. Please try again.', remaining };
    }
    await recordChallengePassed(userId, tenantId, sessionId, 'MFA challenge passed with a passkey.');
    return { success: true, message: 'MFA verification successful' };
}

/** Check a passkey's answer and record its use. The passkey's id, or null when it is refused. */
export async function checkPasskeyAnswer(
    person: { userId: string; tenantId: string },
    host: PasskeyHost,
    response: PasskeyAssertion,
    expectedChallenge: (challenge: string) => Promise<boolean>,
): Promise<string | null> {
    const { userId, tenantId } = person;
    // Only one of this person's own passkeys, in this workspace, made on one of
    // this deployment's hosts. The answer must still come from a page on THIS host.
    const passkey = await prisma.userPasskey.findFirst({
        where: { credentialId: response.id, userId, tenantId, rpId: { in: rpIdsOf(host) } },
        select: { id: true, rpId: true, credentialId: true, publicKey: true, signCount: true, transports: true },
    });
    if (!passkey) return null;
    const answer = await verified(userId, () =>
        verifyAuthenticationResponse({
            response: { ...response, clientExtensionResults: {} },
            expectedChallenge,
            expectedOrigin: host.origins,
            expectedRPID: passkey.rpId,
            requireUserVerification: true,
            credential: {
                id: passkey.credentialId,
                publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
                counter: passkey.signCount,
                transports: passkey.transports as AuthenticatorTransport[],
            },
        }),
    );
    if (!answer?.verified) return null;

    // `updateMany`, so a passkey removed since the read above passes nothing.
    const used = await prisma.userPasskey.updateMany({
        where: { id: passkey.id, userId, tenantId },
        data: {
            signCount: Math.min(answer.authenticationInfo.newCounter, MAX_SIGN_COUNT),
            synced: answer.authenticationInfo.credentialBackedUp,
            lastUsedAt: new Date(),
        },
    });
    return used.count === 1 ? passkey.id : null;
}

// ─── List and remove ────────────────────────────────────────────────

/** The caller's passkeys in this workspace, newest first. */
export async function listPasskeys(ctx: RequestContext, host: PasskeyHost | null): Promise<PasskeySummary[]> {
    const rows = await prisma.userPasskey.findMany({
        where: { userId: ctx.userId, tenantId: ctx.tenantId },
        select: { id: true, createdAt: true, lastUsedAt: true, synced: true, rpId: true },
        orderBy: { createdAt: 'desc' },
        take: MAX_PASSKEYS_PER_WORKSPACE,
    });
    const here = host ? rpIdsOf(host) : [];
    return rows.map(({ rpId, ...row }) => ({ ...row, madeOn: rpId, usableHere: here.includes(rpId) }));
}

/** Remove one of the caller's own passkeys. An admin's reset is `removeMfaEnrollment`. */
export async function removePasskey(ctx: RequestContext, passkeyId: string): Promise<void> {
    await assertMayRemoveSecondFactor(ctx, ctx.userId);
    const removed = await removeOwnSecondFactor(ctx, { passkeyId });
    if (removed === 0) throw notFound('Passkey not found');
    await logEvent(prisma, ctx, {
        action: 'MFA_REMOVED',
        entityType: 'User',
        entityId: ctx.userId,
        details: 'Removed one of their own passkeys',
        detailsJson: mfaAccessDetails(ctx.userId, 'passkey_removed'),
    });
}

// ─── Helpers ────────────────────────────────────────────────────────

/** The hosts whose passkeys may be asked for on a page of `host`. */
function rpIdsOf(host: PasskeyHost): string[] {
    return [host.rpId, ...host.related];
}

/** A challenge belongs to a sign-in, so a request that names no live one gets none. */
export async function assertLiveSession(userId: string, sessionId: string | null): Promise<string> {
    if (!sessionId || !(await isLiveSessionOf(userId, sessionId))) {
        throw forbidden('Your sign-in could not be confirmed. Sign out, then sign in again.');
    }
    return sessionId;
}

function descriptorOf(passkey: { credentialId: string; transports: string[] }) {
    return {
        id: passkey.credentialId,
        transports: passkey.transports as AuthenticatorTransport[],
    };
}

function withTransports(response: PasskeyAttestation) {
    return {
        ...response,
        clientExtensionResults: {},
        response: {
            ...response.response,
            transports: response.response.transports as AuthenticatorTransport[] | undefined,
        },
    };
}

/**
 * Run the library's check. It throws for an answer it refuses (another origin,
 * a spent challenge, a signature that does not match), which here is an
 * ordinary "no": the reason is logged for the operator and not told.
 */
async function verified<T>(userId: string, check: () => Promise<T>): Promise<T | null> {
    try {
        return await check();
    } catch (err) {
        logger.warn('passkey answer refused', {
            component: 'mfa',
            userId,
            reason: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}
