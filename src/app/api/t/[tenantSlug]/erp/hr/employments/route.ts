import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import type { EmploymentCreateInput } from '@/lib/erp/hr/wire';
import { createEmployment, listEmployments } from '@/app-layer/usecases/erp/hr/employments';
import { HrEmploymentCreateBody, HrEmploymentListQuery } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string };

/** The employments the caller may open (P22.1). No pay and no identifier. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const query = HrEmploymentListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listEmployments(ctx, query));
    }),
);

/** Open an employment. The usecase also asks for the payroll key, and refuses another profile by name. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const body = HrEmploymentCreateBody.parse(await req.json());
        const employment = await createEmployment(ctx, { ...body, profile: body.profile as EmploymentCreateInput['profile'] });
        return jsonResponse(employment, { status: employment.replayed ? 200 : 201 });
    }),
);
