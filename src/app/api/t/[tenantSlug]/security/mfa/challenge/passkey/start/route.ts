import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { startPasskeyChallenge } from '@/app-layer/usecases/passkeys';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { passkeyHostOf } from '@/lib/auth/passkey-host';
import { activeMemberWorkspaceId } from '@/lib/auth/workspace-mfa';
import { currentSessionIdOf } from '@/lib/security/session-tracker';

/**
 * POST /api/t/[tenantSlug]/security/mfa/challenge/passkey/start
 *
 * What the browser needs to ask for one of the caller's passkeys during the
 * sign-in challenge. As for a code, the workspace is the one in the URL.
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

    const options = await startPasskeyChallenge({
        userId: session.user.id,
        tenantId,
        sessionId: await currentSessionIdOf(req),
        host: passkeyHostOf(req.headers),
    });
    return jsonResponse({ options });
});
