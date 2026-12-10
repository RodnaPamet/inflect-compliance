/**
 * The server's one reader of a workspace's product edition (Infleqt Audit 0b).
 *
 * The edition is the ORGANIZATION's (`Organization.productEdition`); a
 * workspace with no organization is `COMPLIANCE`. Read from the database on
 * every call, never cached: the claim in the session is the edge's fast path,
 * and this read is the authority behind it.
 */
import { logger } from '@/lib/observability/logger';
import type { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { forbidden } from '@/lib/errors/types';
import {
    NOT_IN_EDITION,
    coerceEdition,
    editionAdmitsFlatApiPath,
    editionAdmitsPage,
    editionAdmitsTenantPath,
    isEditionGatedTenantPath,
    editionAdmitsSideDoor,
    type EditionSideDoor,
    type ProductEdition,
} from './edition';

/**
 * A workspace, named by id or slug, or by the organization its row names. The
 * last form costs no read when the workspace has no organization, which is
 * every workspace the audit edition can never apply to.
 */
export type TenantRef =
    | { readonly tenantId: string }
    | { readonly tenantSlug: string }
    | { readonly organizationId: string | null | undefined };

export async function readTenantEdition(tenant: TenantRef): Promise<ProductEdition> {
    if ('organizationId' in tenant) {
        if (!tenant.organizationId) return 'COMPLIANCE';
        const org = await prisma.organization.findUnique({
            where: { id: tenant.organizationId },
            select: { productEdition: true },
        });
        // A named organization that cannot be read is not shown to be the
        // whole product: the narrower edition applies.
        return org ? coerceEdition(org.productEdition) : 'AUDIT';
    }
    const where = 'tenantId' in tenant ? { id: tenant.tenantId } : { slug: tenant.tenantSlug };
    const row = await prisma.tenant.findUnique({
        where,
        select: { organization: { select: { productEdition: true } } },
    });
    return coerceEdition(row?.organization?.productEdition ?? null);
}

/** Whether the workspace's edition admits a tenant page path. */
export async function tenantEditionAdmitsPage(tenantSlug: string, pathname: string | null | undefined): Promise<boolean> {
    return editionAdmitsPage(await readTenantEdition({ tenantSlug }), pathname);
}

/**
 * The API gate: refuse a request whose path the workspace's edition does not
 * admit. Called by the context builders with the request, for a session and
 * for an API key alike. A call with no request is a server component's, whose
 * page the `(app)` layout has already judged.
 */
export async function assertEditionAdmitsRequest(tenant: TenantRef, req: NextRequest | undefined): Promise<void> {
    if (!req) return;
    const edition = await readTenantEdition(tenant);
    if (edition === 'COMPLIANCE') return;
    const pathname = new URL(req.url).pathname;
    const admitted = isEditionGatedTenantPath(pathname)
        ? editionAdmitsTenantPath(edition, pathname)
        : editionAdmitsFlatApiPath(edition, pathname);
    if (!admitted) throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
}

/**
 * Whether a workspace's edition refuses this side door. A surface that already
 * reads the workspace row selects `organization.productEdition` there and asks
 * `editionAdmitsSideDoor`, or spreads `sideDoorTenantWhere` into its lookup;
 * this reads the edition for one that has neither.
 *
 * Fails closed: an edition that cannot be read refuses, and is logged.
 */
export async function tenantRefusesSideDoor(tenant: TenantRef, door: EditionSideDoor): Promise<boolean> {
    try {
        return !editionAdmitsSideDoor(await readTenantEdition(tenant), door);
    } catch (err) {
        logger.warn('edition: unreadable at a side door, refused', {
            component: 'edition',
            door,
            error: err instanceof Error ? err.message : String(err),
        });
        return true;
    }
}
