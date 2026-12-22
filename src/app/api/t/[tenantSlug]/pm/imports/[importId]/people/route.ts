/**
 * The people the file names, and who each of them is: a member, or nobody.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { ImportPeopleSchema } from '@/app-layer/schemas/pm/import.schemas';
import { listImportPeople, setImportPeople } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; importId: string };

export const GET = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<Params>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse({ people: await listImportPeople(ctx, params.importId) });
        }),
    ),
);

export const PUT = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<Params>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
            const { people } = await parseJsonBody(req, ImportPeopleSchema);
            return jsonResponse(await setImportPeople(ctx, params.importId, people, expectedVersionFrom(req)));
        }),
    ),
);
