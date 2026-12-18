/**
 * GET /api/t/[tenantSlug]/client/requests/[requestId]/templates/[templateId]/download
 * — a template file the firm attached to a request, for a Client who sees the
 * request (Infleqt Audit 4Uf). No audit row (owner decision 123); the
 * file-egress ledger records it, as it does every file that leaves.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { downloadClientRequestTemplate } from '@/app-layer/usecases/client-evidence-requests';
import { recordFileDistribution } from '@/app-layer/services/file-distribution';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';
import { servedFileResponse } from '@/lib/http/served-file-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { tenantSlug: string; requestId: string; templateId: string };

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const result = await downloadClientRequestTemplate(ctx, p.requestId, p.templateId);
    await recordFileDistribution({
        tenantId: ctx.tenantId,
        fileRecordId: result.fileRecordId,
        sha256: result.sha256,
        channel: 'EVIDENCE_DOWNLOAD',
        actorUserId: ctx.userId,
        signedUrlExpiresAt: result.mode === 'redirect' ? new Date(Date.now() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000) : null,
    });
    return servedFileResponse(result);
});
