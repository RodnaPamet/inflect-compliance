/**
 * GET /api/t/[tenantSlug]/policies/[id]/export
 *
 * B9 — Policy document export. Streams the policy as a fully
 * branded PDF carrying:
 *   • A front cover with the brand wordmark + classification chip
 *     + provenance row (version + effective date + next review).
 *   • A clickable Table of Contents.
 *   • Body sections with explicit page breaks.
 *   • The shared per-page header + footer chrome.
 *
 * Plan check: PDF exports require `PDF_EXPORTS` (TRIAL+). Match the
 * surface of `/api/t/.../reports/pdf/generate`.
 *
 * Auth: `requirePermission('policies.view')`, the key the policy list
 * and detail reads take, so anyone who can view a policy can export it
 * and nobody else can, and a refusal writes an `AUTHZ_DENIED` row.
 * `generatePolicyDocumentPdf` asserts the same key for other callers.
 *
 * Audit logging lives inside the usecase (`generatePolicyDocumentPdf`
 * writes a `POLICY_EXPORTED` audit-log entry once the PDF builds
 * cleanly). The route stays thin — the
 * `policy-routes-guardrail` structural rule forbids `logEvent`
 * calls in policy routes; logging is a usecase-layer concern.
 *
 * Query string:
 *   `classification` — one of PUBLIC | INTERNAL | CONFIDENTIAL |
 *   RESTRICTED. Defaults to INTERNAL. Drives the cover chip + the
 *   per-page footer suffix.
 */
import { exporterLocale } from '@/lib/pdf/wording';
import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { generatePolicyDocumentPdf } from '@/app-layer/reports/pdf/policyDocument';
import type { PolicyClassification } from '@/lib/pdf/policyLayout';
import { FEATURES } from '@/lib/entitlements';
import { requireFeature } from '@/lib/entitlements-server';
import { logger } from '@/lib/observability/logger';
import { contentDispositionHeader } from '@/lib/http/content-disposition';

// Force Node.js runtime — PDFKit needs stream/zlib/Buffer.
export const runtime = 'nodejs';
export const maxDuration = 60;

function collectPdfBuffer(pdfDoc: PDFKit.PDFDocument): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        pdfDoc.on('data', (chunk: Buffer) => chunks.push(chunk));
        pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
        pdfDoc.on('error', reject);
        pdfDoc.end();
    });
}

const VALID_CLASSIFICATIONS: ReadonlyArray<PolicyClassification> = [
    'PUBLIC',
    'INTERNAL',
    'CONFIDENTIAL',
    'RESTRICTED',
];

function parseClassification(raw: string | null): PolicyClassification {
    if (!raw) return 'INTERNAL';
    const upper = raw.toUpperCase();
    return (VALID_CLASSIFICATIONS as ReadonlyArray<string>).includes(upper)
        ? (upper as PolicyClassification)
        : 'INTERNAL';
}

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>('policies.view', async (req: NextRequest, { params }, ctx) => {
        await requireFeature(ctx.tenantId, FEATURES.PDF_EXPORTS);

        const url = new URL(req.url);
        const classification = parseClassification(
            url.searchParams.get('classification'),
        );

        let pdfDoc: PDFKit.PDFDocument;
        try {
            pdfDoc = await generatePolicyDocumentPdf(ctx, params.id, {
                classification,
                // In the exporter's language (#5996, owner decision 2026-11-28).
                locale: exporterLocale(req),
            });
        } catch (err) {
            logger.error('Policy PDF generation failed', {
                component: 'report',
                policyId: params.id,
            });
            throw err;
        }

        const pdfBuffer = await collectPdfBuffer(pdfDoc);
        const dateStr = new Date().toISOString().slice(0, 10);
        const fileName = `policy_${params.id}_${dateStr}.pdf`;

        return new Response(new Uint8Array(pdfBuffer), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(fileName),
                'Cache-Control': 'no-store',
            },
        });
    }),
);
