/**
 * POST /api/admin/organizations/:slug/modules — the platform operator grants a
 * module (CRM, ERP) to an organization, or withdraws it (Inflect Business
 * P02.1, U26). Platform key only; there is no session or organization-admin
 * path to it. Each workspace of the organization then holds the module unless
 * an organization admin switched it off there, and only while the release flag
 * names the workspace.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiErrorHandling } from '@/lib/errors/api';
import { verifyPlatformApiKey, PlatformAdminError } from '@/lib/auth/platform-admin';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

/** The granted modules, as the body names them. */
const MODULE_VALUES = GRANTED_MODULES as readonly [GrantedModuleId, ...GrantedModuleId[]];

const Body = z
    .object({
        module: z.enum(MODULE_VALUES),
        granted: z.boolean(),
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
        const result = await setOrganizationModuleGrantAsPlatform({
            organizationSlug: slug,
            module: body.module,
            granted: body.granted,
            requestId: req.headers.get('x-request-id'),
        });
        return NextResponse.json(result, { status: 200 });
    },
);
