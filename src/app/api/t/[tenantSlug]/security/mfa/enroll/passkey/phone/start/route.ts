import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { startPhoneEnrollment } from '@/app-layer/usecases/passkey-phone';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/enroll/passkey/phone/start
 *
 * The secret of a link the caller's page shows as a QR code, to make a passkey
 * on their phone. Only for oneself, and not before giving a second factor one
 * already has here (`assertMayAddSecondFactor`).
 */
export const POST = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const ctx = await getTenantCtx(await paramsPromise, req);
    return jsonResponse(
        await startPhoneEnrollment(ctx, {
            host: passkeyHostOf(req.headers),
            sessionId: await currentSessionIdOf(req),
        }),
    );
});
