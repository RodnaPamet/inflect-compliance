/**
 * The server's one reader of a workspace's product edition (Infleqt Audit 0b).
 *
 * The edition is the ORGANIZATION's (`Organization.productEdition`); a
 * workspace with no organization is `COMPLIANCE`. Read from the database on
 * every call, never cached: the claim in the session is the edge's fast path,
 * and this read is the authority behind it.
 */
import type { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { forbidden } from '@/lib/errors/types';
import {
    NOT_IN_EDITION,
    coerceEdition,
    editionAdmitsFlatApiPath,
    editionAdmitsTenantPath,
    isEditionGatedTenantPath,
    type ProductEdition,
} from './edition';

type TenantRef = { readonly tenantId: string } | { readonly tenantSlug: string };

export async function readTenantEdition(tenant: TenantRef): Promise<ProductEdition> {
    const where = 'tenantId' in tenant ? { id: tenant.tenantId } : { slug: tenant.tenantSlug };
    const row = await prisma.tenant.findUnique({
        where,
        select: { organization: { select: { productEdition: true } } },
    });
    return coerceEdition(row?.organization?.productEdition ?? null);
}

/** Whether the workspace's edition admits a tenant page path. */
export async function tenantEditionAdmitsPage(tenantSlug: string, pathname: string | null | undefined): Promise<boolean> {
    const edition = await readTenantEdition({ tenantSlug });
    if (edition === 'COMPLIANCE') return true;
    // No path to judge (the header is stamped by the middleware on every
    // request): refuse, since nothing shows the page is in the edition.
    if (!pathname) return false;
    return editionAdmitsTenantPath(edition, pathname);
}

/**
 * The API gate: refuse a request whose path the workspace's edition does not
 * admit. Called by the context builders with the request, for a session and
 * for an API key alike. A call with no request is a server component's, whose
 * page the `(app)` layout has already judged.
 */
export async function assertEditionAdmitsRequest(tenantId: string, req: NextRequest | undefined): Promise<void> {
    if (!req) return;
    const edition = await readTenantEdition({ tenantId });
    if (edition === 'COMPLIANCE') return;
    const pathname = new URL(req.url).pathname;
    const admitted = isEditionGatedTenantPath(pathname)
        ? editionAdmitsTenantPath(edition, pathname)
        : editionAdmitsFlatApiPath(edition, pathname);
    if (!admitted) throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
}
