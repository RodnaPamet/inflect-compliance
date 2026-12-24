import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { VerifyMfaInput } from '@/app-layer/schemas/mfa.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import {
    checkRateLimit,
    refundRateLimitAttempt,
    resetRateLimit,
    MFA_VERIFY_LIMIT,
    MFA_WRONG_CODE_LIMIT,
} from '@/lib/security/rate-limit';
import { verifyMfaChallenge } from '@/app-layer/usecases/mfa-challenge';
import { jsonResponse } from '@/lib/api-response';
import { activeMemberWorkspaceId } from '@/lib/auth/workspace-mfa';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

function tooManyAttempts(retryAfterMs: number) {
    const retrySeconds = Math.ceil(retryAfterMs / 1000);
    return jsonResponse(
        {
            success: false,
            error: `Too many verification attempts. Please try again in ${retrySeconds} seconds.`,
            retryAfterMs,
        },
        { status: 429 },
    );
}

/**
 * POST /api/t/[tenantSlug]/security/mfa/challenge/verify
 *
 * Verifies a TOTP code during the MFA challenge (login flow).
 * On success, records the pass on THIS session's UserSession row, which the
 * jwt callback reads to clear the workspace's pending challenge.
 *
 * Rate limited twice: 5 attempts per 15 min at this workspace (5 min
 * lockout), and 10 wrong codes per hour for the person across all of them
 * (30 min lockout), which no correct code clears.
 *
 * Body: { code: "123456" }
 */
export const POST = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    // Get current session
    const session = await auth();
    if (!session?.user?.id) {
        return jsonResponse({ error: 'Not authenticated' }, { status: 401 });
    }

    const userId = session.user.id;

    // The code is checked against the workspace in the URL, whose enrolment
    // it belongs to. It used to be checked against the session's primary
    // workspace whatever the URL said, which was the only workspace whose
    // policy was ever asked (src/lib/auth/workspace-mfa.ts). The edge sends a
    // pending primary to its own challenge page, so that case is unchanged.
    const { tenantSlug } = await paramsPromise;
    const tenantId = await activeMemberWorkspaceId(userId, tenantSlug);
    if (!tenantId) {
        return jsonResponse({ error: 'No tenant context' }, { status: 400 });
    }

    // ── Rate Limit Check ────────────────────────────────────────────
    const workspaceKey = `mfa-challenge:${userId}:${tenantId}`;
    const rateCheck = checkRateLimit(workspaceKey, MFA_VERIFY_LIMIT);
    if (!rateCheck.allowed) return tooManyAttempts(rateCheck.retryAfterMs);

    // Parse body
    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return jsonResponse({ error: 'Invalid request' }, { status: 400 });
    }

    const parsed = VerifyMfaInput.safeParse(body);
    if (!parsed.success) {
        return jsonResponse(
            { error: 'Invalid code format' },
            { status: 400 },
        );
    }

    // Charged before the code is read, and given back if it is correct.
    const personKey = `mfa-wrong-code:${userId}`;
    const personCheck = checkRateLimit(personKey, MFA_WRONG_CODE_LIMIT);
    if (!personCheck.allowed) {
        refundRateLimitAttempt(workspaceKey);
        return tooManyAttempts(personCheck.retryAfterMs);
    }

    // Delegate to usecase
    const result = await verifyMfaChallenge(
        userId,
        tenantId,
        parsed.data.code,
        Math.min(rateCheck.remaining, personCheck.remaining),
        await currentSessionIdOf(req),
    );

    if (!result.success) {
        return jsonResponse({
            success: false,
            error: result.message,
            remaining: result.remaining,
        });
    }

    resetRateLimit(workspaceKey);
    refundRateLimitAttempt(personKey);

    return jsonResponse({
        success: true,
        message: result.message,
    });
});
