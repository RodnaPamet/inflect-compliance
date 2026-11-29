/**
 * #6034 — the auditor agent's workpapers, for the workpapers page.
 *
 *   GET /api/t/:slug/audits/workpapers?procedureId=&periodLabel=&auditorAgentId=
 *       the newest workpapers (at most the usecase's cap, with `truncated`)
 *
 * Gated by `audits.manage` OR `audits.workpaper_view`, the gate every workpaper
 * read asserts: OWNER, ADMIN and (owner decision 2026-11-29) AUDITOR, who reads
 * them for reliance review. A denial writes a hash-chained `AUTHZ_DENIED` row.
 * Nothing here writes: a workpaper is written once, by the auditor agent's run.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { listAuditWorkpaperPage } from '@/app-layer/usecases/audit-workpaper';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

const FiltersSchema = z
    .object({
        procedureId: z.string().min(1).max(200).optional(),
        periodLabel: z.string().min(1).max(20).optional(),
        auditorAgentId: z.string().min(1).max(200).optional(),
    })
    .strict();

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>(
        { keys: ['audits.manage', 'audits.workpaper_view'], mode: 'any' },
        async (req: NextRequest, _route, ctx) => {
            const filters = FiltersSchema.parse(Object.fromEntries(new URL(req.url).searchParams));
            return jsonResponse(await listAuditWorkpaperPage(ctx, filters));
        },
    ),
);
