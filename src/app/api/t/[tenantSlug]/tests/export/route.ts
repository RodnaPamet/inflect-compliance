/**
 * GET /api/t/[tenantSlug]/tests/export?controlId=X&format=csv|json&period=90
 * Exports test evidence bundle.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getTenantCtx } from '@/app-layer/context';
import { exportTestEvidenceBundle } from '@/app-layer/usecases/test-hardening';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { csvForLocale } from '@/lib/csv/format-csv';
import { exporterLocale } from '@/lib/pdf/wording';

const QuerySchema = z.object({
    controlId: z.string().optional(),
    // Validated, not cast — an unknown format used to slip through as a bad
    // string cast to the union type.
    format: z.enum(['csv', 'json']).default('json'),
    period: z.coerce.number().int().min(1).max(3650).optional(),
});

export const GET = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> }) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    const url = new URL(req.url);
    const parsed = QuerySchema.safeParse({
        controlId: url.searchParams.get('controlId') ?? undefined,
        format: url.searchParams.get('format') ?? undefined,
        period: url.searchParams.get('period') ?? undefined,
    });
    if (!parsed.success) {
        return jsonResponse({ error: 'Invalid query', details: parsed.error.flatten() }, { status: 400 });
    }
    const { controlId, format, period: periodDays } = parsed.data;

    // #5996 — catalogue names in the exporter's language.
    const locale = exporterLocale(req);
    const result = await exportTestEvidenceBundle(ctx, { controlId, format, periodDays, locale });

    if (format === 'csv') {
        // R4-P3 #8 — the bundle is CONTROL-scoped (every run of the control),
        // not a single run. Name the file for the control it covers so the
        // download is self-describing and doesn't read as a per-run export.
        const filename = controlId
            ? `control-${controlId}-test-evidence.csv`
            : 'test-evidence-export.csv';
        return new NextResponse(csvForLocale(result as string, locale), {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
            },
        });
    }

    return jsonResponse(result);
});
