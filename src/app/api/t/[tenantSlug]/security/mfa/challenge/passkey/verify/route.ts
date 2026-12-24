import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { VerifyPasskeyChallengeInput } from '@/app-layer/schemas/mfa.schemas';
import { verifyPasskeyChallenge } from '@/app-layer/usecases/passkeys';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { activeMemberWorkspaceId } from '@/lib/auth/workspace-mfa';
import { checkRateLimit, resetRateLimit, MFA_VERIFY_LIMIT } from '@/lib/security/rate-limit';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/challenge/passkey/verify
 *
 * Checks a passkey's answer to the sign-in challenge. On success, records the
 * pass on THIS session's UserSession row, exactly as a correct code does.
 *
 * Rate limited: 5 attempts per 15 min at this workspace (5 min lockout), on a
 * count of its own. A passkey's answer is a signature, not six digits, so a
 * wrong one says nothing about the authenticator's codes and is not charged to
 * the person's wrong-code count.
 *
 * Body: { response: <the assertion as JSON> }
 */
export const POST = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const session = await auth();
    if (!session?.user?.id) {
        return jsonResponse({ error: 'Not authenticated' }, { status: 401 });
    }
    const userId = session.user.id;
    const { tenantSlug } = await paramsPromise;
    const tenantId = await activeMemberWorkspaceId(userId, tenantSlug);
    if (!tenantId) {
        return jsonResponse({ error: 'No tenant context' }, { status: 400 });
    }

    const rateLimitKey = `mfa-passkey:${userId}:${tenantId}`;
    const rateCheck = checkRateLimit(rateLimitKey, MFA_VERIFY_LIMIT);
    if (!rateCheck.allowed) {
        const retrySeconds = Math.ceil(rateCheck.retryAfterMs / 1000);
        return jsonResponse(
            {
                success: false,
                error: `Too many verification attempts. Please try again in ${retrySeconds} seconds.`,
                retryAfterMs: rateCheck.retryAfterMs,
            },
            { status: 429 },
        );
    }

    const { response } = await parseJsonBody(req, VerifyPasskeyChallengeInput);
    const result = await verifyPasskeyChallenge({
        userId,
        tenantId,
        sessionId: await currentSessionIdOf(req),
        host: passkeyHostOf(req.headers),
        response,
        remaining: rateCheck.remaining,
    });
    if (!result.success) {
        return jsonResponse({ success: false, error: result.message, remaining: result.remaining });
    }

    resetRateLimit(rateLimitKey);
    return jsonResponse({ success: true, message: result.message });
});
