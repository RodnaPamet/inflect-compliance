/**
 * Sign off a section of a PM checklist record: the named signer, signed in
 * themselves, once the section's results are all in and complete. Anyone else is an
 * audited 403, an API key and an agent included. (Islestone module A33b;
 * Islestone's route of the same path, sub-phase 4.5b, same licensor; its owner decision 473.)
 *
 * Key: `pm_checklists.view` (a signer need not record); the usecase asks the module
 * gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { signChecklistRecordSection } from '@/app-layer/usecases/pm/checklist-record';

type Params = { tenantSlug: string; recordId: string; sectionId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await signChecklistRecordSection(ctx, params.recordId, params.sectionId));
    }),
);
