import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { getCrmDeliveryNoteDocument } from '@/app-layer/usecases/crm/delivery-notes';

export const runtime = 'nodejs';

/**
 * An issued delivery note's stored PDF (P10.3), served after its SHA-256 and
 * size check out against the note and its file record (409
 * `CRM_DELIVERY_NOTE_ALTERED` otherwise). A person who works fulfilment
 * reads any; anybody else reads one under `crm.view` where they see its
 * order, and an order out of sight is a 404.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, noteId: string }>({ keys: ['crm.fulfilment', 'crm.view'], mode: 'any' }, async (_req: NextRequest, { params }, ctx) => {
        const file = await getCrmDeliveryNoteDocument(ctx, params.noteId);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'inline'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Delivery-Note-Document': 'issued',
                'X-Delivery-Note-Content-Hash': file.note.contentHash,
                'X-Delivery-Note-Sha256': file.note.sha256,
            },
        });
    }),
);
