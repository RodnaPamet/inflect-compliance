/**
 * Infleqt Audit 3d — who a request may be asked of, against a real database
 * (owner decision 71).
 *
 * In an audit firm's client workspace a request is asked of the client's
 * people alone: an ACTIVE Client is accepted, and a firm member is refused
 * even when their role can upload evidence. The "Asked of" roster offers the
 * same people the write accepts. A workspace under a COMPLIANCE organization
 * is unchanged: anybody who can upload evidence may be asked, and a Client
 * role never lives there.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'evreq-elig-a';
const C = 'evreq-elig-c';
const ORG_A = 'evreq-elig-org-a';
const ORG_C = 'evreq-elig-org-c';
/** Every person the suite makes. The e-mail column is encrypted, so the cleanup finds them by its lookup hash. */
const PEOPLE = ['auditor', 'auditor2', 'editor', 'client', 'formerClient', 'compAuditor', 'compEditor', 'compReader'] as const;
const emailOf = (key: (typeof PEOPLE)[number]) => `${key}@evreq-elig.test`;

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditA = '';
let auditC = '';

async function clear() {
    for (const t of [A, C]) {
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, C] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_A, ORG_C] } } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((key) => hashForLookup(emailOf(key))) } } });
}

async function person(key: (typeof PEOPLE)[number], tenantId: string, role: Role, status: 'ACTIVE' | 'DEACTIVATED' = 'ACTIVE') {
    const email = emailOf(key);
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    await prisma.tenantMembership.create({
        data: {
            tenantId,
            userId: user.id,
            role,
            status,
            ...(role === Role.CLIENT ? { clientLevel: 'CONTRIBUTOR' as const } : {}),
        },
    });
    people[key] = user.id;
    ctx[key] = makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: user.id });
}

const ask = (who: string, auditId: string, requesteeIds: string[]) =>
    createEvidenceRequest(ctx[who], { auditId, title: `Asked of ${requesteeIds.length}`, requesteeIds });

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG_A, name: 'Audit firm', slug: ORG_A, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: ORG_C, name: 'Compliance org', slug: ORG_C, productEdition: 'COMPLIANCE' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG_A } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C, organizationId: ORG_C } });
    await person('auditor', A, Role.AUDITOR);
    await person('auditor2', A, Role.AUDITOR);
    await person('editor', A, Role.EDITOR);
    await person('client', A, Role.CLIENT);
    await person('formerClient', A, Role.CLIENT, 'DEACTIVATED');
    await person('compAuditor', C, Role.AUDITOR);
    await person('compEditor', C, Role.EDITOR);
    await person('compReader', C, Role.READER);
    auditA = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026', status: 'IN_PROGRESS' } })).id;
    auditC = (await prisma.audit.create({ data: { tenantId: C, title: 'FY2026', status: 'IN_PROGRESS' } })).id;
}, 120_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('who a request may be asked of (Infleqt Audit 3d)', () => {
    it('asks a Client in an audit firm workspace', async () => {
        const request = await ask('auditor', auditA, [people.client]);
        const stored = await prisma.auditEvidenceRequest.findUniqueOrThrow({
            where: { id: request.id },
            select: { requestees: { select: { userId: true } } },
        });
        expect(stored.requestees.map((r) => r.userId)).toEqual([people.client]);
    });

    it('refuses a firm member there, even one who can upload evidence, and writes nothing', async () => {
        const before = await prisma.auditEvidenceRequest.count({ where: { tenantId: A } });
        for (const who of [people.editor, people.auditor2]) {
            await expect(ask('auditor', auditA, [who])).rejects.toMatchObject({
                details: { reason: 'REQUESTEE_NOT_ELIGIBLE' },
            });
        }
        await expect(ask('auditor', auditA, [people.client, people.editor])).rejects.toMatchObject({
            details: { reason: 'REQUESTEE_NOT_ELIGIBLE' },
        });
        await expect(ask('auditor', auditA, [people.formerClient])).rejects.toMatchObject({
            details: { reason: 'REQUESTEE_NOT_ELIGIBLE' },
        });
        expect(await prisma.auditEvidenceRequest.count({ where: { tenantId: A } })).toBe(before);
    });

    it('offers only the active Clients in the "Asked of" roster there', async () => {
        const offered = await listAssignableUsers(ctx.auditor, { evidenceRequesteesOnly: true });
        expect(offered.map((u) => u.id)).toEqual([people.client]);

        const everybody = (await listAssignableUsers(ctx.auditor)).map((u) => u.id);
        expect(everybody).toEqual(expect.arrayContaining([people.auditor, people.editor, people.client]));
    });

    it('is unchanged in Inflect Compliance: whoever can upload evidence is asked', async () => {
        await expect(ask('compAuditor', auditC, [people.compEditor])).resolves.toMatchObject({ id: expect.any(String) });
        await expect(ask('compAuditor', auditC, [people.compReader])).rejects.toMatchObject({
            details: { reason: 'REQUESTEE_NOT_ELIGIBLE' },
        });

        const offered = (await listAssignableUsers(ctx.compAuditor, { evidenceRequesteesOnly: true })).map((u) => u.id);
        expect(offered).toContain(people.compEditor);
        expect(offered).not.toContain(people.compReader);
    });
});
