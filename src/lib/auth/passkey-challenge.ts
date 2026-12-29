/**
 * The random challenge a passkey signs, kept on the server and spent once.
 *
 * It is bound to what it was issued for: adding or answering, the person, the
 * workspace, the sign-in that asked and the host. An answer that arrives for
 * anything else, a second time or after five minutes finds no challenge.
 *
 * Rows live in `VerificationToken` beside the SSO hand-offs and email tokens,
 * apart by identifier prefix, and hold a hash only. A person has at most one
 * open challenge per purpose and workspace: asking again replaces it.
 */
import { createHash } from 'crypto';
import prisma from '@/lib/prisma';

const PREFIX = 'passkey:';
const TTL_MS = 5 * 60 * 1000;

export interface PasskeyChallengeBinding {
    /** The `phone-` ones are answered on the person's phone (`passkey-phone.ts`). */
    purpose: 'enroll' | 'challenge' | 'phone-enroll' | 'phone-challenge';
    userId: string;
    tenantId: string;
    sessionId: string;
    rpId: string;
}

function identifierOf(binding: PasskeyChallengeBinding): string {
    return `${PREFIX}${binding.purpose}:${binding.userId}:${binding.tenantId}`;
}

function tokenOf(binding: PasskeyChallengeBinding, challenge: string): string {
    return createHash('sha256')
        .update(JSON.stringify([identifierOf(binding), binding.sessionId, binding.rpId, challenge]))
        .digest('hex');
}

/** Keep `challenge` as the one open challenge for `binding`. */
export async function keepPasskeyChallenge(
    binding: PasskeyChallengeBinding,
    challenge: string,
): Promise<void> {
    const now = new Date();
    const identifier = identifierOf(binding);
    await prisma.verificationToken.deleteMany({
        where: {
            OR: [{ identifier }, { identifier: { startsWith: PREFIX }, expires: { lt: now } }],
        },
    });
    await prisma.verificationToken.create({
        data: {
            identifier,
            token: tokenOf(binding, challenge),
            expires: new Date(now.getTime() + TTL_MS),
        },
    });
}

/** Spend `challenge`: true once, for exactly the binding it was kept for. */
export async function spendPasskeyChallenge(
    binding: PasskeyChallengeBinding,
    challenge: string,
): Promise<boolean> {
    const spent = await prisma.verificationToken.deleteMany({
        where: {
            identifier: identifierOf(binding),
            token: tokenOf(binding, challenge),
            expires: { gt: new Date() },
        },
    });
    return spent.count === 1;
}
