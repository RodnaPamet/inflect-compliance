import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { FinishPasskeyEnrollmentInput } from '@/app-layer/schemas/mfa.schemas';
import { finishPasskeyEnrollment } from '@/app-layer/usecases/passkeys';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withValidatedBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { checkRateLimit, resetRateLimit, MFA_ENROLL_VERIFY_LIMIT } from '@/lib/security/rate-limit';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/enroll/passkey/verify
 *
 * Checks the passkey the browser made and adds it to the caller's account in
 * this workspace. It counts as this session's pass here.
 *
 * Rate limited: 10 attempts per 15 min.
 *
 * Body: { response: <the credential as JSON> }
 */
export const POST = withApiErrorHandling(withValidatedBody(
    FinishPasskeyEnrollmentInput,
    async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> }, body) => {
        const ctx = await getTenantCtx(await paramsPromise, req);

        const rateLimitKey = `mfa-enroll-passkey:${ctx.userId}`;
        const rateCheck = checkRateLimit(rateLimitKey, MFA_ENROLL_VERIFY_LIMIT);
        if (!rateCheck.allowed) {
            const retrySeconds = Math.ceil(rateCheck.retryAfterMs / 1000);
            return jsonResponse(
                { success: false, error: `Too many attempts. Please try again in ${retrySeconds} seconds.` },
                { status: 429 },
            );
        }

        const result = await finishPasskeyEnrollment(ctx, {
            host: passkeyHostOf(req.headers),
            sessionId: await currentSessionIdOf(req),
            response: body.response,
        });
        if (!result.success) {
            return jsonResponse({ success: false, error: 'That passkey was not accepted. Please try again.' });
        }

        resetRateLimit(rateLimitKey);
        return jsonResponse({ success: true, passkeyId: result.passkeyId }, { status: 201 });
    },
));
