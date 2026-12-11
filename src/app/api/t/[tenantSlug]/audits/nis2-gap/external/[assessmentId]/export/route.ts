/**
 * An external NIS2 assessment as a spreadsheet (#6290): summary, the verdict
 * per gap question, the ranked gaps with their remediation steps, and the
 * evidence index. `audits.view`, like reading the assessment. Worded in the
 * exporter's language; sources named by file, page and section, never quoted.
 */
import { NextRequest, NextResponse } from 'next/server';
import { exportNis2ExternalAssessment } from '@/app-layer/usecases/nis2-external-export';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale, reportWording } from '@/lib/pdf/wording';
import { XLSX_CONTENT_TYPE } from '@/lib/xlsx/write-xlsx';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string }>(
        'audits.view',
        async (req: NextRequest, { params }, ctx) => {
            const wording = await reportWording(exporterLocale(req));
            const { filename, bytes } = await exportNis2ExternalAssessment(ctx, params.assessmentId, wording);
            return new NextResponse(Buffer.from(bytes), {
                status: 200,
                headers: {
                    'Content-Type': XLSX_CONTENT_TYPE,
                    'Content-Disposition': contentDispositionHeader(filename),
                    'Cache-Control': 'no-store',
                },
            });
        },
    ),
);
