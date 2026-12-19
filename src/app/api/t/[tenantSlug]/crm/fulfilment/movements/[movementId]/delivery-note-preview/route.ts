import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { CrmDeliveryNotePreviewBody } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { previewCrmDeliveryNote } from '@/app-layer/usecases/crm/delivery-notes';

export const runtime = 'nodejs';

/**
 * The note a delivery would get, as a watermarked DRAFT PDF: unnumbered and
 * not stored (P10.3). A POST because it carries the field values; it writes
 * nothing.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, movementId: string }>('crm.fulfilment', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmDeliveryNotePreviewBody);
        const file = await previewCrmDeliveryNote(ctx, params.movementId, body);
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
