import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { startMfaEnrollment } from '@/app-layer/usecases/mfa-enrollment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

/**
 * POST /api/t/[tenantSlug]/security/mfa/enroll/start
 *
 * Starts TOTP MFA enrollment for the authenticated user.
 * Returns the otpauth URI (for QR code rendering) and the base32 secret.
 *
 * The plaintext secret is returned ONCE — it cannot be retrieved after.
 *
 * SECURITY: only the authenticated user can enroll themselves, and a verified
 * authenticator is never replaced: `startMfaEnrollment` answers 409.
 */
export const POST = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);

    const result = await startMfaEnrollment(ctx);

    return jsonResponse({
        otpauthUrl: result.uri,
        secret: result.secret,
        enrollmentId: result.enrollmentId,
    }, { status: 201 });
});
