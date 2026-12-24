/**
 * A PM page as a Markdown file (Islestone module A27c; Islestone's route of the
 * same name, sub-phase 4.1e, same licensor; its owner decision 365):
 * `?format=md`, the page's stored content as the caller may read it
 * (`pm_pages.view`), audited `PAGE_EXPORTED` by the usecase. No other format:
 * the print view is the browser's PDF (`/pm/pages/<id>/print`).
 */
import { NextResponse, type NextRequest } from 'next/server';

import { PageExportQuerySchema } from '@/app-layer/schemas/pm/page.schemas';
import { exportPageMarkdown } from '@/app-layer/usecases/pm/page-export';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
        PageExportQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        const { filename, body } = await exportPageMarkdown(ctx, params.pageId, exporterLocale(req));
        return new NextResponse(body, {
            status: 200,
            headers: {
                'Content-Type': 'text/markdown; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
