/**
 * GET /api/t/[tenantSlug]/audits/evidence-requests/[requestId]/client-items/[itemId]/download
 * — a file the company uploaded to a request (Infleqt Audit 3b; owner decision
 * 66: the auditors read what the client provided). Anybody who reads the
 * request on the auditor side; the serving gates are the Client's own.
 */
import { NextRequest } from 'next/server';
import { downloadRequestClientFile } from '@/app-layer/usecases/audit-evidence-requests';
import { recordFileDistribution } from '@/app-layer/services/file-distribution';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';
import { servedFileResponse } from '@/lib/http/served-file-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; requestId: string; itemId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, itemId } = await params;
        const result = await downloadRequestClientFile(ctx, requestId, itemId);
        await recordFileDistribution({
            tenantId: ctx.tenantId,
            fileRecordId: result.fileRecordId,
            sha256: result.sha256,
            channel: 'EVIDENCE_DOWNLOAD',
            actorUserId: ctx.userId,
            signedUrlExpiresAt:
                result.mode === 'redirect' ? new Date(Date.now() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000) : null,
        });
        return servedFileResponse(result);
    }),
);
