import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { FinishPhonePasskeyInput } from '@/app-layer/schemas/mfa.schemas';
import { finishPhoneChallenge } from '@/app-layer/usecases/passkey-phone';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { activeMemberWorkspaceId } from '@/lib/auth/workspace-mfa';
import { checkRateLimit, resetRateLimit, MFA_VERIFY_LIMIT } from '@/lib/security/rate-limit';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/verify
 *
 * Passes the sign-in challenge the caller's phone answered with a passkey, for
 * the number that phone shows. The pass goes on THIS session's UserSession row,
 * exactly as a correct code's does.
 *
 * Rate limited together with a passkey used here: 5 attempts per 15 min at this
 * workspace (5 min lockout). The link keeps its own count of five as well.
 *
 * Body: { token, number }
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

    const { token, number } = await parseJsonBody(req, FinishPhonePasskeyInput);
    const result = await finishPhoneChallenge({
        userId,
        tenantId,
        sessionId: await currentSessionIdOf(req),
        host: passkeyHostOf(req.headers),
        token,
        number,
    });
    if (!result.success) return jsonResponse(result);

    resetRateLimit(rateLimitKey);
    return jsonResponse(result);
});
