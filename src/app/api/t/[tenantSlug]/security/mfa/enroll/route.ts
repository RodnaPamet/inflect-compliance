import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { getTenantCtx } from '@/app-layer/context';
import { getUserMfaStatus } from '@/app-layer/usecases/mfa';
import { removeMfaEnrollment } from '@/app-layer/usecases/mfa-enrollment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';

/**
 * GET /api/t/[tenantSlug]/security/mfa/enroll
 *
 * Returns the current user's second factors in this tenant: the authenticator
 * app's status and their passkeys.
 */
export const GET = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    const session = await auth();
    const status = await getUserMfaStatus(ctx, session?.user?.tenantId, passkeyHostOf(req.headers));

    return jsonResponse(status);
});

/**
 * DELETE /api/t/[tenantSlug]/security/mfa/enroll
 *
 * Removes the authenticated user's own authenticator app, or, as an admin,
 * every second factor of a target user.
 * Body (optional): { targetUserId: "..." }
 */
export const DELETE = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);

    let targetUserId: string | undefined;
    try {
        const body = await req.json();
        targetUserId = body?.targetUserId;
    } catch {
        // No body — remove own enrollment
    }

    const result = await removeMfaEnrollment(ctx, targetUserId);

    if (!result.removed) {
        return jsonResponse(
            { error: 'No MFA enrollment found to remove.' },
            { status: 404 },
        );
    }

    return jsonResponse({ success: true, message: 'MFA enrollment removed.' });
});
