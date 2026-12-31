/**
 * One status report (Islestone module 7.4b): read it (GET), save what a person
 * wrote in its sections (PUT, `{ sections: [{ key, text, drafted? }] }`; one left out
 * keeps its own; `drafted` names the answer a model's text came from, 7.4d), or throw
 * a draft away (DELETE, 204). Both writes name the version the
 * caller read (`If-Match` required, 428 without; 409 `VERSION_CONFLICT`). A filed
 * report is never changed or deleted: 409 `REPORT_FILED`.
 *
 * Keys: read under `pm_analytics.view`, written under `pm_projects.edit`. The
 * usecase asks the module gate and every key again, and refuses anybody but a
 * signed-in person. A report of a project the caller does not see is a 404.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { discardStatusReportDraft, getStatusReport, saveStatusReportTexts } from '@/app-layer/usecases/pm/status-report';
import { StatusReportTextsSchema } from '@/app-layer/schemas/pm/status-report.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; reportId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_analytics.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getStatusReport(ctx, params.reportId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, StatusReportTextsSchema);
        return jsonResponse(await saveStatusReportTexts(ctx, params.reportId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        await discardStatusReportDraft(ctx, params.reportId, expectedVersionFrom(req));
        return new NextResponse(null, { status: 204 });
    }),
);
