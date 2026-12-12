import { cache } from 'react';
import { notFound, unstable_rethrow } from 'next/navigation';
import { getClientCtx } from '@/app-layer/context';
import prisma from '@/lib/prisma';

/**
 * The Client's context for one request (Infleqt Audit 2a), shared by the
 * namespace's layout and pages (`cache` reads it once).
 *
 * `getClientCtx` applies every tenant gate and refuses any other role and any
 * workspace outside the audit edition; a refusal is a 404 here. A redirect it
 * raises (the workspace's MFA challenge) is passed through.
 *
 * The frame names two parties (3a): the client company, which is this
 * workspace, and the audit firm, which is its organization. Only the two names
 * are read: nothing else of the firm reaches a Client.
 */
export const loadClient = cache(async (tenantSlug: string) => {
    try {
        const ctx = await getClientCtx({ tenantSlug });
        const tenant = await prisma.tenant.findUnique({
            where: { id: ctx.tenantId },
            select: { name: true, organization: { select: { name: true } } },
        });
        return {
            ctx,
            workspaceName: tenant?.name ?? tenantSlug,
            firmName: tenant?.organization?.name ?? null,
        };
    } catch (e) {
        unstable_rethrow(e);
        notFound();
    }
});
