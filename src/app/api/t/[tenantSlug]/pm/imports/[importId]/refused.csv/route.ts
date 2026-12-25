/**
 * The refused rows as CSV: the line, the code and the row's cells, each defused if it
 * opens like a formula. Audited with the count alone.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { refusedRowsCsv } from '@/app-layer/usecases/pm/work-import';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; importId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
            const { fileName, body } = await refusedRowsCsv(ctx, params.importId, exporterLocale(req));
            return new NextResponse(body, {
                status: 200,
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': contentDispositionHeader(fileName),
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }),
    ),
);
