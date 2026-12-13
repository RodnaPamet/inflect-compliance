/**
 * POST /api/admin/organizations/:slug/module-policy — the platform operator
 * puts an organization in EXPLICIT module mode (Inflect Business P02.1b,
 * decision D2): its workspaces then reach the Platform surfaces and the
 * modules they hold, and nothing of GRC or Audit. Platform key only; there is
 * no session or organization-admin path to it. Accepted only for an
 * organization with no workspace, and one-way: `LEGACY` is accepted only as a
 * no-op on an organization that is already LEGACY.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiErrorHandling } from '@/lib/errors/api';
import { verifyPlatformApiKey, PlatformAdminError } from '@/lib/auth/platform-admin';
import { setOrganizationModulePolicyAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { MODULE_POLICY_MODES } from '@/lib/modules/policy';

const Body = z
    .object({
        mode: z.enum(MODULE_POLICY_MODES),
    })
    .strict();

export const POST = withApiErrorHandling(
    async (req: NextRequest, ctx: { params: Promise<{ slug: string }> }) => {
        try {
            verifyPlatformApiKey(req);
        } catch (err) {
            if (err instanceof PlatformAdminError) {
                return NextResponse.json({ error: err.message }, { status: err.status });
            }
            throw err;
        }

        const { slug } = await ctx.params;
        const body = Body.parse(await req.json());
        const result = await setOrganizationModulePolicyAsPlatform({
            organizationSlug: slug,
            mode: body.mode,
            requestId: req.headers.get('x-request-id'),
        });
        return NextResponse.json(result, { status: 200 });
    },
);
