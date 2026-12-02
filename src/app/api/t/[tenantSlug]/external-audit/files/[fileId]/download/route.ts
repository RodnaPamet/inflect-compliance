/**
 * GET /api/t/[tenantSlug]/external-audit/files/[fileId]/download — the
 * External auditor's only download (#6043; DOWNLOAD means evidence files
 * only, owner decision 2026-11-29).
 *
 * The grant must allow EVIDENCE downloads; then every gate a member's
 * download passes (stored, tenant key, AV scan, version chain, owning record
 * neither orphaned, deleted nor archived); then the file must be held by
 * evidence the grant's scope reaches. It is recorded as a member's download
 * is: `EVIDENCE_DOWNLOADED` and a distribution row on channel
 * `EVIDENCE_DOWNLOAD`. There is no preview.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getExternalAuditCtx } from '@/app-layer/context';
import { downloadExternalAuditEvidenceFile } from '@/app-layer/usecases/external-audit-reads';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader, sanitizeContentDispositionFilename } from '@/lib/http/content-disposition';
import { recordFileDistribution } from '@/app-layer/services/file-distribution';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string; fileId: string }> }) => {
        const p = await params;
        const ctx = await getExternalAuditCtx(p, req);
        const result = await downloadExternalAuditEvidenceFile(ctx, p.fileId);
        const safeName = sanitizeContentDispositionFilename(result.originalName);

        // The ledger, as the member route records it (never throws).
        await recordFileDistribution({
            tenantId: ctx.tenantId,
            fileRecordId: p.fileId,
            sha256: result.sha256,
            channel: 'EVIDENCE_DOWNLOAD',
            actorUserId: ctx.userId,
            signedUrlExpiresAt:
                result.mode === 'redirect' ? new Date(Date.now() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000) : null,
        });

        if (result.mode === 'redirect') {
            return NextResponse.redirect(result.downloadUrl, {
                status: 302,
                headers: { 'Cache-Control': 'private, no-cache, no-store', 'X-Content-SHA256': result.sha256 },
            });
        }

        const nodeStream = result.stream;
        const webStream = new ReadableStream({
            start(controller) {
                nodeStream.on('data', (chunk: string | Buffer) =>
                    controller.enqueue(new Uint8Array(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))),
                );
                nodeStream.on('end', () => controller.close());
                nodeStream.on('error', (err: Error) => controller.error(err));
            },
            cancel() {
                nodeStream.destroy();
            },
        });
        return new NextResponse(webStream, {
            status: 200,
            headers: {
                'Content-Type': result.mimeType || 'application/octet-stream',
                'Content-Disposition': contentDispositionHeader(safeName),
                'Content-Length': String(result.sizeBytes),
                'X-Content-SHA256': result.sha256,
                'Cache-Control': 'private, no-cache',
            },
        });
    },
);
