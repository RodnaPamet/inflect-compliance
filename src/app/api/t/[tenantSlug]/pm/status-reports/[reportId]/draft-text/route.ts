/**
 * The text of a status report's draft, written by a model for a person to change
 * (Islestone module 7.4d). GET says whether the button is there for this person. POST
 * asks, about the version the caller read (`If-Match` required, 428 without; 409
 * `VERSION_CONFLICT`, `REPORT_FIGURES_OLD`), in the reader's language, and answers
 * the drafted texts by section; nothing is stored. DELETE (`?answer=`, 204) takes back a
 * draft of which nothing was saved. The refusals of the question itself are in
 * `docs/module-questions.md`.
 *
 * Key: `pm_projects.edit`; the usecase asks the module gate and every key again, and
 * refuses anybody but a signed-in person. A report of a project the caller does not see
 * is a 404.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { TakeBackTextDraftSchema } from '@/app-layer/schemas/pm/status-report.schemas';
import { draftStatusReportText, getStatusReportTextOffer, takeBackStatusReportText } from '@/app-layer/usecases/pm/status-report-text';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { exporterLocale } from '@/lib/pdf/wording';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; reportId: string };

// The model has two minutes to answer.
export const maxDuration = 150;

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getStatusReportTextOffer(ctx, params.reportId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await draftStatusReportText(ctx, params.reportId, expectedVersionFrom(req), exporterLocale(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const { answer } = TakeBackTextDraftSchema.parse(Object.fromEntries(new URL(req.url).searchParams));
        await takeBackStatusReportText(ctx, params.reportId, answer);
        return new NextResponse(null, { status: 204 });
    }),
);
