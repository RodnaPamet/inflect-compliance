/**
 * A passkey on the person's phone, reached by a QR code of our own.
 *
 * A browser has such a code itself, but not every browser: Firefox on Linux
 * asks for a security key instead, and the others need Bluetooth on both
 * devices. Ours works wherever a page and a phone camera do.
 *
 *   computer  startPhoneLink    -> a link, shown as a QR code
 *   phone     openPhoneLink     -> whose it is, and the WebAuthn options
 *             answerPhoneLink   -> the passkey is checked; a six-digit number
 *   computer  finishPhone…      -> the number is typed; only now anything counts
 *
 * WHY THE NUMBER GOES FROM THE PHONE TO THE COMPUTER. The browser's own code
 * proves by Bluetooth that the phone is beside the computer, and ours cannot.
 * Somebody who has a password could start a sign-in and send its code to the
 * account's owner. Scanning it and using the passkey is therefore not enough:
 * the owner would also have to hand over the number, as with an authenticator
 * code. The other way round, a number shown beside the QR code, would travel to
 * the owner in the same picture and prove nothing.
 *
 * It also decides whose phone it was when a passkey is ADDED: one made by
 * somebody who photographed the screen is dropped, because its number is on
 * their phone.
 *
 * The link is a secret of 256 bits, kept as a hash, good for five minutes, one
 * answer and five tries at the number, and bound to the sign-in that asked. The
 * number's hash is made with the link, so the row alone does not give it away.
 */
import { createHash, randomBytes, randomInt } from 'crypto';
import type { Prisma } from '@prisma/client';
import type {
    PublicKeyCredentialCreationOptionsJSON,
    PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server';
import { prisma } from '@/lib/prisma';
import { keepPasskeyChallenge, spendPasskeyChallenge } from '@/lib/auth/passkey-challenge';
import type { PasskeyHost } from '@/lib/auth/passkey-host';
import type { PasskeyAssertion, PasskeyAttestation } from '../schemas/mfa.schemas';
import type { RequestContext } from '../types';
import { recordChallengeFailed, recordChallengePassed } from './mfa-challenge';
import { assertMayAddSecondFactor } from './mfa-enrollment';
import {
    assertLiveSession,
    assertPasskeysAvailable,
    checkNewPasskey,
    checkPasskeyAnswer,
    keepNewPasskey,
    passkeyCreationOptions,
    passkeyRequestOptions,
    type NewPasskey,
} from './passkeys';

const LINK_TTL_MS = 5 * 60 * 1000;
/** Tries at the number before the link is spent. */
export const MAX_NUMBER_TRIES = 5;

export type PhoneLinkUse = 'enroll' | 'challenge';

/**
 * Why the computer's number was not taken: the phone has not finished, the
 * number is another one, or the link is over and a new code is needed.
 */
export type PhoneNumberRefusal = 'NOT_YET' | 'WRONG_NUMBER' | 'START_AGAIN';
export type PhoneNumberResult = { success: true } | { success: false; reason: PhoneNumberRefusal };

interface Asker {
    userId: string;
    tenantId: string;
    sessionId: string | null;
    host: PasskeyHost | null;
}

const hashOf = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// ─── On the computer: the link ──────────────────────────────────────

/** Start adding a passkey that lives on the caller's phone. */
export async function startPhoneEnrollment(
    ctx: RequestContext,
    args: { host: PasskeyHost | null; sessionId: string | null },
): Promise<{ token: string }> {
    await assertMayAddSecondFactor(ctx);
    return startPhoneLink('enroll', { userId: ctx.userId, tenantId: ctx.tenantId, ...args });
}

/** Start answering the sign-in challenge with a passkey on the caller's phone. */
export async function startPhoneChallenge(asker: Asker): Promise<{ token: string }> {
    assertPasskeysAvailable(asker.host);
    // Refuses somebody with no passkey here before they reach for their phone.
    await passkeyRequestOptions(asker, asker.host);
    return startPhoneLink('challenge', asker);
}

async function startPhoneLink(use: PhoneLinkUse, asker: Asker): Promise<{ token: string }> {
    const { userId, tenantId, host } = asker;
    assertPasskeysAvailable(host);
    const sessionId = await assertLiveSession(userId, asker.sessionId);

    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const link = {
        sessionId,
        rpId: host.rpId,
        tokenHash: hashOf(token),
        numberHash: null,
        tries: 0,
        expiresAt: new Date(now.getTime() + LINK_TTL_MS),
    };
    // Nothing else reads an expired row, so the next start by anybody sweeps them.
    await prisma.passkeyPhoneLink.deleteMany({ where: { expiresAt: { lt: now } } });
    // One open link per person, workspace and use: asking again replaces it.
    const key = { userId, tenantId, use };
    await prisma.passkeyPhoneLink.deleteMany({ where: key });
    await prisma.passkeyPhoneLink.create({ data: { ...key, ...link } });
    return { token };
}

// ─── On the phone ───────────────────────────────────────────────────

export type OpenedPhoneLink = { email: string; workspace: string } & (
    | { purpose: 'enroll'; options: PublicKeyCredentialCreationOptionsJSON }
    | { purpose: 'challenge'; options: PublicKeyCredentialRequestOptionsJSON }
);

/** The open link behind `token` on this host, not answered yet. */
async function unansweredLink(token: string, host: PasskeyHost | null) {
    if (!host) return null;
    const link = await prisma.passkeyPhoneLink.findUnique({ where: { tokenHash: hashOf(token) } });
    return link && link.rpId === host.rpId && link.numberHash === null && link.expiresAt > new Date() ? link : null;
}

function challengeOf(link: { use: string; userId: string; tenantId: string; sessionId: string; rpId: string }) {
    const { userId, tenantId, sessionId, rpId } = link;
    const purpose = link.use === 'enroll' ? ('phone-enroll' as const) : ('phone-challenge' as const);
    return { purpose, userId, tenantId, sessionId, rpId };
}

/** What the phone shows and asks its passkey. Null when the link is not good (any more). */
export async function openPhoneLink(args: {
    token: string;
    host: PasskeyHost | null;
    productName: string;
}): Promise<OpenedPhoneLink | null> {
    const link = await unansweredLink(args.token, args.host);
    if (!link || !args.host) return null;
    const [user, tenant] = await Promise.all([
        prisma.user.findUniqueOrThrow({ where: { id: link.userId }, select: { email: true } }),
        prisma.tenant.findUniqueOrThrow({ where: { id: link.tenantId }, select: { name: true } }),
    ]);
    const whose = { email: user.email, workspace: tenant.name };
    const opened: OpenedPhoneLink =
        link.use === 'enroll'
            ? { ...whose, purpose: 'enroll', options: await passkeyCreationOptions(link, link.rpId, args.productName) }
            : { ...whose, purpose: 'challenge', options: await passkeyRequestOptions(link, args.host) };
    await keepPasskeyChallenge(challengeOf(link), opened.options.challenge);
    return opened;
}

/** Check what the phone's passkey answered. The number to type on the computer, or null. */
export async function answerPhoneLink(args: {
    token: string;
    host: PasskeyHost | null;
    response: PasskeyAttestation | PasskeyAssertion;
}): Promise<string | null> {
    const { token, host, response } = args;
    const link = await unansweredLink(token, host);
    if (!link || !host) return null;

    const spend = (challenge: string) => spendPasskeyChallenge(challengeOf(link), challenge);
    let made: NewPasskey | null = null;
    if (link.use === 'enroll') {
        if (!('attestationObject' in response.response)) return null;
        made = await checkNewPasskey(link.userId, host, response as PasskeyAttestation, spend);
        if (!made) return null;
    } else {
        if (!('signature' in response.response)) return null;
        if (!(await checkPasskeyAnswer(link, host, response as PasskeyAssertion, spend))) {
            await recordChallengeFailed(link.userId, link.tenantId, 'MFA challenge failed with a passkey on a phone.');
            return null;
        }
    }

    const number = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const kept = await prisma.passkeyPhoneLink.updateMany({
        where: { id: link.id, numberHash: null },
        data: {
            numberHash: hashOf(token, number),
            ...(made ? { newPasskey: made as unknown as Prisma.InputJsonValue } : {}),
        },
    });
    return kept.count === 1 ? number : null;
}

// ─── On the computer: the number ────────────────────────────────────

/** Add the passkey the phone made, once its number is typed on the computer that asked. */
export async function finishPhoneEnrollment(
    ctx: RequestContext,
    args: { host: PasskeyHost | null; sessionId: string | null; token: string; number: string },
): Promise<PhoneNumberResult> {
    await assertMayAddSecondFactor(ctx);
    const { link, refusal } = await takeAnsweredLink('enroll', { ...args, userId: ctx.userId, tenantId: ctx.tenantId });
    if (refusal) return { success: false, reason: refusal };
    await keepNewPasskey(ctx, link.rpId, link.newPasskey as unknown as NewPasskey);
    return { success: true };
}

/** Pass the challenge the phone's passkey answered, once its number is typed on the computer that asked. */
export async function finishPhoneChallenge(
    asker: Asker & { token: string; number: string },
): Promise<PhoneNumberResult> {
    const { userId, tenantId } = asker;
    const { link, refusal } = await takeAnsweredLink('challenge', asker);
    if (refusal) {
        if (refusal === 'WRONG_NUMBER') {
            await recordChallengeFailed(userId, tenantId, 'MFA challenge failed: a wrong number from the phone.');
        }
        return { success: false, reason: refusal };
    }
    await recordChallengePassed(
        userId,
        tenantId,
        link.sessionId,
        'MFA challenge passed with a passkey on a phone, by QR code.',
    );
    return { success: true };
}

type AnsweredLink = { rpId: string; sessionId: string; newPasskey: Prisma.JsonValue };

/** Spend the caller's own answered link for the right number. */
async function takeAnsweredLink(
    use: PhoneLinkUse,
    args: Asker & { token: string; number: string },
): Promise<{ link: AnsweredLink; refusal?: undefined } | { link?: undefined; refusal: PhoneNumberRefusal }> {
    const { userId, tenantId, host, token, number } = args;
    assertPasskeysAvailable(host);
    const sessionId = await assertLiveSession(userId, args.sessionId);

    const mine = { userId, tenantId, use, sessionId, rpId: host.rpId, tokenHash: hashOf(token) };
    const link = await prisma.passkeyPhoneLink.findFirst({ where: { ...mine, expiresAt: { gt: new Date() } } });
    if (!link) return { refusal: 'START_AGAIN' };
    if (link.numberHash === null) return { refusal: 'NOT_YET' };

    // The try is counted before the number is looked at, so tries sent at once
    // cannot outrun the count.
    const counted = await prisma.passkeyPhoneLink.updateMany({
        where: { id: link.id, tries: { lt: MAX_NUMBER_TRIES } },
        data: { tries: { increment: 1 } },
    });
    if (counted.count === 0) return { refusal: 'START_AGAIN' };
    if (hashOf(token, number) !== link.numberHash) return { refusal: 'WRONG_NUMBER' };

    // The delete is the claim: of two requests with the right number one wins.
    const taken = await prisma.passkeyPhoneLink.deleteMany({ where: { id: link.id } });
    return taken.count === 1 ? { link } : { refusal: 'START_AGAIN' };
}
