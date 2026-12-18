/**
 * GET /api/t/[tenantSlug]/audits/evidence-requests/[requestId]/templates/[templateId]/download
 * — a template file, for anybody who sees the request on the firm's side
 * (Infleqt Audit 4Uf). No audit row (owner decision 123); the file-egress
 * ledger records it, as it does every file that leaves.
 */
import { NextRequest } from 'next/server';
import { downloadRequestTemplate } from '@/app-layer/usecases/evidence-request-templates';
import { recordFileDistribution } from '@/app-layer/services/file-distribution';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';
import { servedFileResponse } from '@/lib/http/served-file-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; requestId: string; templateId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, templateId } = await params;
        const result = await downloadRequestTemplate(ctx, requestId, templateId);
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
