/**
 * A synthetic ERP world for the general ledger's integration suites
 * (Inflect Business P15): three workspaces and six people, made and removed
 * against the real database.
 *
 * - T1 holds ERP only (no CRM, GRC or Audit work in it; with `explicitT1` its
 *   organization is EXPLICIT, so GRC and Audit are refused too);
 * - T2 is another organization's ERP workspace;
 * - T3 is flagged for ERP, but its organization holds no grant: ERP is off.
 *
 * People in T1: an OWNER, a second OWNER (the "controller", so dual control
 * has two people who may approve), an EDITOR (the bookkeeper: no
 * `accounting_approve`), a READER and an AUDITOR.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { makeRequestContext } from './make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from './audit-cleanup';
import { erpCutoverTables } from './erp-cutover-fixture';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';

export type LedgerPerson = 'owner' | 'controller' | 'clerk' | 'reader' | 'auditor' | 'owner2' | 'owner3';

export interface LedgerWorld {
    T1: string;
    T2: string;
    T3: string;
    tenants: string[];
    user: Record<LedgerPerson, string>;
    ctxOf(tenantId: string, person: LedgerPerson): Promise<RequestContext>;
    setUp(): Promise<void>;
    /** Removes the workspaces; `ledgerTables` are deleted first, in order. */
    tearDown(ledgerTables: ReadonlyArray<(where: { where: { tenantId: { in: string[] } } }) => Promise<unknown>>): Promise<void>;
}

export function ledgerWorld(prisma: PrismaClient, prefix: string, opts: { explicitT1?: boolean } = {}): LedgerWorld {
    const suite = randomUUID().slice(0, 8);
    const orgs = [`${prefix}-a-${suite}`, `${prefix}-b-${suite}`, `${prefix}-c-${suite}`];
    const T1 = `${prefix}-t1-${suite}`;
    const T2 = `${prefix}-t2-${suite}`;
    const T3 = `${prefix}-t3-${suite}`;
    const tenants = [T1, T2, T3];
    const saved = process.env.MODULE_PREVIEW_ERP_TENANTS;
    const orgId: Record<string, string> = {};
    const user: Record<LedgerPerson, string> = { owner: '', controller: '', clerk: '', reader: '', auditor: '', owner2: '', owner3: '' };

    async function ctxOf(tenantId: string, person: LedgerPerson): Promise<RequestContext> {
        const userId = user[person];
        const t = await resolveTenantContext({ tenantId }, userId);
        return makeRequestContext(t.role, {
            requestId: randomUUID(),
            userId,
            tenantId: t.tenant.id,
            tenantSlug: t.tenant.slug,
            role: t.role,
            membershipRole: t.membership.role,
            permissions: t.permissions,
            appPermissions: t.appPermissions,
            heldModules: t.heldModules,
        });
    }

    async function setUp(): Promise<void> {
        process.env.MODULE_PREVIEW_ERP_TENANTS = tenants.join(',');
        for (const slug of orgs) {
            // An EXPLICIT organization reaches the modules it holds and nothing of GRC or Audit.
            const policy = opts.explicitT1 && slug === orgs[0] ? { modulePolicy: 'EXPLICIT' as const } : {};
            orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug, ...policy } })).id;
        }
        await prisma.organizationModuleGrant.createMany({
            data: [{ organizationId: orgId[orgs[0]], module: 'ERP' }, { organizationId: orgId[orgs[1]], module: 'ERP' }],
        });
        const orgOf: Record<string, string> = { [T1]: orgs[0], [T2]: orgs[1], [T3]: orgs[2] };
        for (const t of tenants) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
        for (const k of Object.keys(user) as LedgerPerson[]) {
            const email = `${prefix}-${k}-${suite}@example.test`;
            user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Ledger ${k}` } })).id;
        }
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: T1, userId: user.owner, role: Role.OWNER },
                { tenantId: T1, userId: user.controller, role: Role.OWNER },
                { tenantId: T1, userId: user.clerk, role: Role.EDITOR },
                { tenantId: T1, userId: user.reader, role: Role.READER },
                { tenantId: T1, userId: user.auditor, role: Role.AUDITOR },
                { tenantId: T2, userId: user.owner2, role: Role.OWNER },
                { tenantId: T3, userId: user.owner3, role: Role.OWNER },
            ],
        });
    }

    async function tearDown(ledgerTables: ReadonlyArray<(where: { where: { tenantId: { in: string[] } } }) => Promise<unknown>>): Promise<void> {
        if (saved === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
        else process.env.MODULE_PREVIEW_ERP_TENANTS = saved;
        const inTenants = { where: { tenantId: { in: tenants } } };
        await deleteAuditRowsForTenants(prisma, tenants);
        for (const del of [...ledgerTables, ...erpCutoverTables(prisma)]) await del(inTenants);
        await prisma.erpAccountingPolicy.deleteMany(inTenants);
        await prisma.erpFiscalPeriod.deleteMany(inTenants);
        await prisma.erpBook.deleteMany(inTenants);
        await prisma.tenant.updateMany({ where: { id: { in: tenants } }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany(inTenants);
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
        const userIds = Object.values(user);
        await deleteAuditRowsForUsers(prisma, userIds);
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }

    return { T1, T2, T3, tenants, user, ctxOf, setUp, tearDown };
}

/** The reason code a refused promise carries, or `resolved`. */
export async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `status-${e.status ?? 'none'}`;
    }
    return 'resolved';
}
