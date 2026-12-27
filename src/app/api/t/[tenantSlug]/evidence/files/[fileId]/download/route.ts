/**
 * GET /api/t/[tenantSlug]/evidence/files/[fileId]/download
 * 
 * Secure file download: tenant-scoped, role-gated.
 * - S3 provider: responds with 302 redirect to presigned URL
 * - Local provider: streams file with correct headers
 *
 * `?purpose=preview` is the details panel's inline image/PDF and the
 * gallery's thumbnail. It passes every gate a download does and is recorded
 * as `EVIDENCE_PREVIEWED` / ledger channel `EVIDENCE_PREVIEW` instead of as a
 * download (#4277). Any other value, or none, is a download.
 */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { downloadEvidenceFile } from '@/app-layer/usecases/evidence';
import { withApiErrorHandling } from '@/lib/errors/api';
import { servedFileResponse } from '@/lib/http/served-file-response';
import { recordFileDistribution } from '@/app-layer/services/file-distribution';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';

export const GET = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string; fileId: string }> }) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    const purpose = req.nextUrl.searchParams.get('purpose') === 'preview' ? 'preview' : 'download';
    const result = await downloadEvidenceFile(ctx, params.fileId, { purpose });

    // ─── Distribution ledger ───
    //
    // Recorded HERE, at the one place both serving modes pass through, rather
    // than per-mode below. The two modes are not the same kind of exposure and
    // the ledger says which: a redirect hands out a signed URL that keeps
    // working for SIGNED_DOWNLOAD_URL_TTL_SECONDS no matter what the row later
    // says, whereas a streamed response is already delivered in full — nothing
    // left to expire. Either way somebody may hold a copy, which is what the
    // ledger answers if the file turns out to be harmful; only one of the two
    // has an end date to state.
    //
    // The recorder never throws, so this cannot fail a legitimate download.
    await recordFileDistribution({
        tenantId: ctx.tenantId,
        fileRecordId: params.fileId,
        sha256: result.sha256,
        channel: purpose === 'preview' ? 'EVIDENCE_PREVIEW' : 'EVIDENCE_DOWNLOAD',
        actorUserId: ctx.userId,
        signedUrlExpiresAt:
            result.mode === 'redirect'
                ? new Date(Date.now() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000)
                : null,
    });

    return servedFileResponse(result);
});
