import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { startPhoneChallenge } from '@/app-layer/usecases/passkey-phone';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { activeMemberWorkspaceId } from '@/lib/auth/workspace-mfa';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/start
 *
 * The secret of a link the challenge page shows as a QR code, to answer it with
 * a passkey on the caller's phone. As for a code, the workspace is the one in the URL.
 */
export const POST = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const session = await auth();
    if (!session?.user?.id) {
        return jsonResponse({ error: 'Not authenticated' }, { status: 401 });
    }
    const { tenantSlug } = await paramsPromise;
    const tenantId = await activeMemberWorkspaceId(session.user.id, tenantSlug);
    if (!tenantId) {
        return jsonResponse({ error: 'No tenant context' }, { status: 400 });
    }

    const link = await startPhoneChallenge({
        userId: session.user.id,
        tenantId,
        sessionId: await currentSessionIdOf(req),
        host: passkeyHostOf(req.headers),
    });
    return jsonResponse(link);
});
