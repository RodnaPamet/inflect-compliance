import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { CRM_INTAKE_READ_LIMIT, CRM_INTAKE_SUBMIT_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { readPublishedCrmIntakeForm, submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';

// PUBLIC unauthenticated (Inflect Business P03.1b): a prospect reads a
// published CRM intake form and submits it. The form's public id is the only
// thing that names the workspace; the usecase finds it, asks that the
// workspace holds CRM now, and refuses any tenant, owner or source in the
// body (strict schema). Every refusal of the form itself reads 404.
//
// `withApiErrorHandling` throttles only mutations, so the read is throttled
// here, per IP; the submission has its own, stricter budget.
function applyReadRateLimit(req: NextRequest): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: 'crm-intake-read',
        config: CRM_INTAKE_READ_LIMIT,
        ip: getClientIp(req),
    });
    return enforcement.response ?? null;
}

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ publicId: string }> }) => {
        const { publicId } = await params;
        const limited = applyReadRateLimit(req);
        if (limited) return limited;
        return jsonResponse(await readPublishedCrmIntakeForm(publicId));
    },
);

export const POST = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ publicId: string }> }) => {
        const { publicId } = await params;
        const body: unknown = await req.json().catch(() => null);
        return jsonResponse(await submitCrmIntake(publicId, body), { status: 202 });
    },
    { rateLimit: { config: CRM_INTAKE_SUBMIT_LIMIT, scope: 'crm-intake-submit' } },
);
