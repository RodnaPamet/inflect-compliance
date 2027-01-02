/**
 * The server's one reader of a workspace's product edition (Infleqt Audit 0b).
 *
 * The edition is the ORGANIZATION's (`Organization.productEdition`); a
 * workspace with no organization is `COMPLIANCE`. Read from the database on
 * every request, never kept from one to the next: the claim in the session is the
 * edge's fast path, and this read is the authority behind it. The layouts and the
 * page of one render share one read (React's `cache`).
 */
import { oncePerRequest } from '@/lib/server/request-once';
import { logger } from '@/lib/observability/logger';
import type { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { ConflictError, forbidden } from '@/lib/errors/types';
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
import { ROLE_NOT_IN_EDITION, editionAdmitsTenantRole } from './roles';

/**
 * A workspace, named by id or slug, or by the organization its row names. The
 * last form costs no read when the workspace has no organization, which is
 * every workspace the audit edition can never apply to.
 */
export type TenantRef =
    | { readonly tenantId: string }
    | { readonly tenantSlug: string }
    /** `known`: what a context builder read of the organization already (`gate-facts.server`). */
    | { readonly organizationId: string | null | undefined; readonly known?: { readonly edition: string | null } };

export async function readTenantEdition(tenant: TenantRef): Promise<ProductEdition> {
    if ('organizationId' in tenant) {
        if (!tenant.organizationId) return 'COMPLIANCE';
        return tenant.known ? editionOfOrganization(tenant.known.edition) : organizationEditionOnce(tenant.organizationId);
    }
    const where = 'tenantId' in tenant ? { id: tenant.tenantId } : { slug: tenant.tenantSlug };
    const row = await prisma.tenant.findUnique({
        where,
        select: { organization: { select: { productEdition: true } } },
    });
    return coerceEdition(row?.organization?.productEdition ?? null);
}

/** A named organization that cannot be read is not shown to be the whole product: the narrower edition applies. */
const editionOfOrganization = (stored: string | null): ProductEdition => (stored === null ? 'AUDIT' : coerceEdition(stored));

const organizationEditionOnce = oncePerRequest(async (organizationId: string): Promise<ProductEdition> => {
    const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { productEdition: true } });
    return editionOfOrganization(org?.productEdition ?? null);
});

/**
 * Several workspaces' editions in one read, for a writer that handles a batch
 * (the sign-in redemption of pending invites). A workspace the read does not
 * return is absent from the map; the caller decides what absence means.
 */
export async function readTenantEditions(tenantIds: readonly string[]): Promise<Map<string, ProductEdition>> {
    if (tenantIds.length === 0) return new Map();
    const rows = await prisma.tenant.findMany({
        where: { id: { in: [...new Set(tenantIds)] } },
        select: { id: true, organization: { select: { productEdition: true } } },
        take: 100,
    });
    return new Map(rows.map((t) => [t.id, coerceEdition(t.organization?.productEdition ?? null)] as const));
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

/** The sentence a writer refuses a role outside the workspace's edition with. */
export const ROLE_NOT_IN_EDITION_MESSAGE = 'That role is not part of Infleqt Audit. Choose Partner, Manager or Auditor.';

/**
 * Refuse a membership role the workspace's edition does not hold (Infleqt
 * Audit 1c): Editor, Reader and AI admin in an audit firm's workspace. Every
 * writer of a membership role asks this before it writes, the people-facing
 * ones as a 409 (`ROLE_NOT_IN_EDITION`); the directory writers ask
 * `tenantEditionAdmitsRole` and skip instead, so a sign-in is never refused
 * for a mapping the firm cannot fix in the product.
 */
export async function assertEditionAdmitsTenantRole(tenant: TenantRef, role: string): Promise<void> {
    if (!(await tenantEditionAdmitsRole(tenant, role))) {
        throw new ConflictError(ROLE_NOT_IN_EDITION_MESSAGE, { reason: ROLE_NOT_IN_EDITION, role });
    }
}

/** Whether the workspace's edition holds this membership role. An edition that cannot be read holds only the audit edition's roles. */
export async function tenantEditionAdmitsRole(tenant: TenantRef, role: string): Promise<boolean> {
    let edition: ProductEdition;
    try {
        edition = await readTenantEdition(tenant);
    } catch (err) {
        logger.warn('edition: unreadable at a role writer, narrowed', {
            component: 'edition',
            error: err instanceof Error ? err.message : String(err),
        });
        edition = 'AUDIT';
    }
    return editionAdmitsTenantRole(edition, role);
}
