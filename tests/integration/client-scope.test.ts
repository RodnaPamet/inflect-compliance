/**
 * Infleqt Audit 2b (#6232) against a real database: a Client's level on its
 * membership, a Client as a requestee, and which requests each level reads.
 *
 *   - the CHECK "TenantMembership_client_level_iff_client": a CLIENT
 *     membership carries a level, and no other membership does;
 *   - an auditor sends a request to a Client, who holds no `evidence.upload`;
 *     a Client of another workspace is refused;
 *   - `clientEvidenceRequestWhere` over real rows: a manager reads the
 *     company's requests that are out with it, a contributor those asked of
 *     it, neither reads a draft or a cancelled request, and a Client of
 *     another workspace reads none of them.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    openEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { clientEvidenceRequestWhere } from '@/app-layer/policies/client-scope';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-scope-it-a';
const B = 'client-scope-it-b';
const EMAIL = '@client-scope-it.test';
/** Everybody the suite creates, cleared by name before and after. */
const KEYS = ['auditor', 'manager', 'contributor', 'colleague', 'outsideClient', 'nolevel', 'levelled-reader'] as const;
const CHECK = 'TenantMembership_client_level_iff_client';

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    // By hash: the address itself is stored encrypted, so matching it finds nobody.
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function user(key: (typeof KEYS)[number]): Promise<string> {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    return u.id;
}

async function member(key: (typeof KEYS)[number], tenantId: string, role: Role, clientLevel?: ClientLevel) {
    const userId = await user(key);
    await prisma.tenantMembership.create({ data: { tenantId, userId, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

beforeAll(async () => {
    await clear();
    for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await member('auditor', A, Role.AUDITOR);
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('contributor', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('outsideClient', B, Role.CLIENT, 'MANAGER');
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const checkViolation = expect.objectContaining({ message: expect.stringContaining(CHECK) });

describe('the level lives on a CLIENT membership, and only there', () => {
    it('the CHECK is present and validated', async () => {
        const rows = await prisma.$queryRawUnsafe<Array<{ convalidated: boolean }>>(
            `SELECT convalidated FROM pg_constraint WHERE conname = $1`,
            CHECK,
        );
        expect(rows).toEqual([{ convalidated: true }]);
    });

    it('refuses a CLIENT membership with no level', async () => {
        const userId = await user('nolevel');
        await expect(prisma.tenantMembership.create({ data: { tenantId: A, userId, role: Role.CLIENT } })).rejects.toEqual(
            checkViolation,
        );
    });

    it('refuses a level on any other role', async () => {
        const userId = await user('levelled-reader');
        await expect(
            prisma.tenantMembership.create({ data: { tenantId: A, userId, role: Role.READER, clientLevel: 'MANAGER' } }),
        ).rejects.toEqual(checkViolation);
    });

    it('refuses clearing a Client\'s level in place', async () => {
        await expect(
            prisma.tenantMembership.update({
                where: { tenantId_userId: { tenantId: A, userId: people.contributor } },
                data: { clientLevel: null },
            }),
        ).rejects.toEqual(checkViolation);
    });
});

describe('a Client is a requestee, and each level reads its own', () => {
    it('end to end', async () => {
        // A Client holds no `evidence.upload`, and is still someone a request is sent to.
        const asked = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Bank confirmations',
            requesteeIds: [people.contributor],
        });
        const others = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Inventory count sheets',
            requesteeIds: [people.colleague],
        });
        const cancelled = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Withdrawn request',
            requesteeIds: [people.contributor],
        });
        const draft = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Still being written',
            requesteeIds: [people.contributor],
        });
        await openEvidenceRequests(ctx.auditor, { requestIds: [asked.id, others.id, cancelled.id], notifyByEmail: false });
        await transitionEvidenceRequest(ctx.auditor, cancelled.id, { transition: 'CANCEL' });

        // A Client of ANOTHER workspace is not eligible.
        await expect(
            createEvidenceRequest(ctx.auditor, { auditId, title: 'Wrong company', requesteeIds: [people.outsideClient] }),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'REQUESTEE_NOT_ELIGIBLE' } });

        const seen = async (who: string) =>
            (
                await prisma.auditEvidenceRequest.findMany({
                    where: clientEvidenceRequestWhere(ctx[who]),
                    select: { title: true },
                    orderBy: { number: 'asc' },
                })
            ).map((r) => r.title);

        // The manager reads every request out with the company, asked of them or not.
        expect(await seen('manager')).toEqual(['Bank confirmations', 'Inventory count sheets']);
        // A contributor reads only the ones asked of it.
        expect(await seen('contributor')).toEqual(['Bank confirmations']);
        expect(await seen('colleague')).toEqual(['Inventory count sheets']);
        // Neither the draft nor the cancelled request is anybody's on the client side.
        expect(draft.status).toBe('DRAFT');
        // A Client of another workspace reads none of them.
        expect(await seen('outsideClient')).toEqual([]);
    });
});
