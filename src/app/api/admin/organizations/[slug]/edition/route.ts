/**
 * POST /api/admin/organizations/:slug/edition — the platform operator sets an
 * organization's product edition (Infleqt Audit 0b). Platform key only; there
 * is no session or organization-admin path to it.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiErrorHandling } from '@/lib/errors/api';
import { verifyPlatformApiKey, PlatformAdminError } from '@/lib/auth/platform-admin';
import { setOrganizationEditionAsPlatform } from '@/app-layer/usecases/org-product-edition';
import { PRODUCT_EDITIONS } from '@/lib/edition/edition';

const Body = z.object({ edition: z.enum(PRODUCT_EDITIONS) }).strict();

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
        const result = await setOrganizationEditionAsPlatform({
            organizationSlug: slug,
            edition: body.edition,
            requestId: req.headers.get('x-request-id'),
        });
        return NextResponse.json(result, { status: 200 });
    },
);
