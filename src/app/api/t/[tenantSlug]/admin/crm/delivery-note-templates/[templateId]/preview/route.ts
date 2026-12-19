import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { CrmDeliveryNoteTemplatePreviewQuery } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { previewCrmDeliveryNoteTemplate } from '@/app-layer/usecases/crm/delivery-note-templates';

export const runtime = 'nodejs';

/**
 * A template version laid out over a made-up delivery, as a watermarked
 * DRAFT PDF, `?locale=bg|en&version=N` (its latest version when left out;
 * P10.3). Nothing is stored. `inline`, so the browser shows it; the bytes
 * are a PDF built by the server.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, templateId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const query = CrmDeliveryNoteTemplatePreviewQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        const file = await previewCrmDeliveryNoteTemplate(ctx, params.templateId, query.locale, query.version ?? null);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'inline'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Delivery-Note-Document': 'draft',
            },
        });
    }),
);
