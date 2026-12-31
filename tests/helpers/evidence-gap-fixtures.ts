/**
 * Fixtures for the evidence-gap suites: a global catalogue, tenants with
 * members, controls and evidence, and their removal. Every name carries the
 * suite's prefix, so two suites on one database never meet.
 */
import type { MappingStrength, PrismaClient, Role } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants } from './audit-cleanup';
import { makeRequestContext } from './make-context';

export type Applicability = 'APPLICABLE' | 'NOT_APPLICABLE';
/** A requirement id, or one with the link's own applicability override. */
export type RequirementRef = string | readonly [requirementId: string, override: Applicability];

export interface EvidenceFields {
    status?: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
    retentionUntil?: Date | null;
    expiredAt?: Date | null;
    nextReviewDate?: Date | null;
    isArchived?: boolean;
    deletedAt?: Date | null;
}

/** Freeze `new Date()`, and only it, for a loader that reads the clock itself. */
export async function atInstant<T>(instant: Date, fn: () => Promise<T>): Promise<T> {
    jest.useFakeTimers({
        now: instant,
        doNotFake: [
            'nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
            'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance',
        ],
    });
    try {
        return await fn();
    } finally {
        jest.useRealTimers();
    }
}

export function evidenceGapFixtures(prisma: PrismaClient, prefix: string) {
    const tenantIds: string[] = [];
    const userIds: string[] = [];
    const frameworkIds: string[] = [];
    /** `<framework key>:<code>` → requirement id. */
    const requirements: Record<string, string> = {};
    /** `<tenant>:<role>` → user id. */
    const users: Record<string, string> = {};
    const codeOf = new Map<string, string>();

    return {
        requirements,
        users,
        /** A control's code from its id. */
        codeOf: (controlId: string) => codeOf.get(controlId) ?? controlId,

        async framework(key: string, codes: readonly string[], sourceUrn = `urn:${prefix}:${key}`) {
            const fw = await prisma.framework.create({
                data: { key, name: key, version: '1', kind: 'INDUSTRY_STANDARD', sourceUrn },
            });
            frameworkIds.push(fw.id);
            await prisma.frameworkRequirement.createMany({
                data: codes.map((code, i) => ({ frameworkId: fw.id, code, title: `${key} ${code}`, sortOrder: i })),
            });
            const rows = await prisma.frameworkRequirement.findMany({ where: { frameworkId: fw.id } });
            for (const r of rows) requirements[`${key}:${r.code}`] = r.id;
            return fw;
        },

        /** Mappings from one framework into another: `[id, source code, target code, strength, validTo?]`. */
        async mappings(
            source: { id: string; key: string },
            target: { id: string; key: string },
            rows: ReadonlyArray<readonly [id: string, from: string, to: string, strength: MappingStrength, validTo?: Date]>,
        ) {
            const set = await prisma.requirementMappingSet.create({
                data: { sourceFrameworkId: source.id, targetFrameworkId: target.id, name: `${prefix} ${source.key} → ${target.key}` },
            });
            await prisma.requirementMapping.createMany({
                data: rows.map(([id, from, to, strength, validTo]) => ({
                    id: `${prefix}-${id}`,
                    mappingSetId: set.id,
                    sourceRequirementId: requirements[`${source.key}:${from}`],
                    targetRequirementId: requirements[`${target.key}:${to}`],
                    strength,
                    validTo: validTo ?? null,
                })),
            });
            return set;
        },

        async tenant(id: string, options: { roles?: readonly Role[]; organizationId?: string; panel?: boolean } = {}) {
            await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: options.organizationId } });
            tenantIds.push(id);
            for (const role of options.roles ?? ['OWNER']) {
                const email = `${role.toLowerCase()}@${id}.test`;
                const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
                userIds.push(user.id);
                users[`${id}:${role}`] = user.id;
                await prisma.tenantMembership.create({
                    data: { tenantId: id, userId: user.id, role, status: 'ACTIVE' },
                });
            }
            if (options.panel) {
                await prisma.tenantSecuritySettings.create({ data: { tenantId: id, evidenceGapPanelEnabled: true } });
            }
            return id;
        },

        ctx: (tenantId: string, role: Role = 'OWNER', overrides: Partial<RequestContext> = {}) =>
            makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: users[`${tenantId}:${role}`], ...overrides }),

        async control(
            tenantId: string,
            code: string,
            links: readonly RequirementRef[],
            applicability: Applicability = 'APPLICABLE',
        ): Promise<string> {
            const c = await prisma.control.create({
                data: { tenantId, code, name: `Control ${code}`, status: 'IMPLEMENTED', applicability },
            });
            codeOf.set(c.id, code);
            await prisma.controlRequirementLink.createMany({
                data: links.map((link) => {
                    const [requirementId, override] = typeof link === 'string' ? [link, null] : link;
                    return { tenantId, controlId: c.id, requirementId, applicability: override };
                }),
            });
            return c.id;
        },

        async evidence(tenantId: string, title: string, controlIds: readonly string[], fields: EvidenceFields = {}): Promise<string> {
            const e = await prisma.evidence.create({
                data: { tenantId, type: 'TEXT', title, status: 'APPROVED', ...fields },
            });
            await prisma.evidenceControlLink.createMany({
                data: controlIds.map((controlId) => ({ tenantId, evidenceId: e.id, controlId })),
            });
            return e.id;
        },

        async cleanup() {
            jest.useRealTimers();
            // Raw deletes: Evidence and Control are soft-delete models, and the
            // app client turns a `deleteMany` on them into an update.
            for (const table of ['EvidenceReview', 'EvidenceControlLink', 'Evidence', 'ControlRequirementLink', 'Control', 'TenantFrameworkPack', 'TenantApiKey', 'TenantSecuritySettings']) {
                await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, tenantIds);
            }
            await deleteAuditRowsForTenants(prisma, tenantIds);
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenantIds);
            });
            await prisma.user.deleteMany({ where: { id: { in: userIds } } });
            await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
            await prisma.requirementMappingSet.deleteMany({
                where: { OR: [{ sourceFrameworkId: { in: frameworkIds } }, { targetFrameworkId: { in: frameworkIds } }] },
            });
            await prisma.frameworkPack.deleteMany({ where: { frameworkId: { in: frameworkIds } } });
            await prisma.controlTemplate.deleteMany({ where: { code: { startsWith: `${prefix}-` } } });
            await prisma.frameworkRequirement.deleteMany({ where: { frameworkId: { in: frameworkIds } } });
            await prisma.framework.deleteMany({ where: { id: { in: frameworkIds } } });
        },
    };
}

export type EvidenceGapFixtures = ReturnType<typeof evidenceGapFixtures>;
