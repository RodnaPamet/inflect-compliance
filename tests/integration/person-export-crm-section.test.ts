/**
 * CRM's part of a one-person export (F4 step 4) against a real database: a
 * contact is found by its id and by the keyed hash of its address, a seller's
 * private contact included, in the recording workspace only.
 *
 * RUN: npx jest tests/integration/person-export-crm-section.test.ts
 */
import { Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { readModulePersonSections } from '@/app-layer/usecases/person-export/module-sections';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const prisma = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn("CRM's part of a one-person export (integration)", () => {
    const runId = randomUUID().slice(0, 12);
    const hash = `pe-hash-${runId}`;
    let tenantA = '';
    let tenantB = '';
    let seller = '';
    let contact = '';
    let otherContact = '';
    let requestId = '';
    let ctx: ReturnType<typeof makeRequestContext>;

    beforeAll(async () => {
        const [tA, tB] = await Promise.all([
            prisma.tenant.create({ data: { name: `pec-a-${runId}`, slug: `peca-${runId}` } }),
            prisma.tenant.create({ data: { name: `pec-b-${runId}`, slug: `pecb-${runId}` } }),
        ]);
        tenantA = tA.id;
        tenantB = tB.id;
        seller = (await prisma.user.create({ data: { email: `pec-seller-${runId}@test.com`, name: 'Seller' } })).id;
        // The seller's own private contact: still the workspace's to answer for.
        contact = (await prisma.crmPerson.create({
            data: { tenantId: tenantA, fullName: 'Petar Contact', nameKey: 'petar contact', emailAddress: 'petar@example.com', emailHash: hash, visibility: 'PRIVATE', ownerUserId: seller },
        })).id;
        otherContact = (await prisma.crmPerson.create({
            data: { tenantId: tenantB, fullName: 'Petar Contact', nameKey: 'petar contact', emailAddress: 'petar@example.com', emailHash: hash },
        })).id;
        await prisma.crmTimelineEvent.create({ data: { tenantId: tenantA, kind: 'PERSON_CREATED', personId: contact } });
        await prisma.crmSuppression.createMany({
            data: [
                { tenantId: tenantA, channel: 'EMAIL', contactHash: hash, addressHint: 'p***@example.com', kind: 'SUPPRESSED', source: 'DELIVERY_EVENT', suppressionCode: 'HARD_BOUNCE' },
                { tenantId: tenantB, channel: 'EMAIL', contactHash: hash, addressHint: 'p***@example.com', kind: 'SUPPRESSED', source: 'DELIVERY_EVENT', suppressionCode: 'HARD_BOUNCE' },
            ],
        });
        requestId = (await prisma.dataSubjectRequest.create({
            data: { subjectKind: 'CRM_CONTACT', crmPersonId: contact, type: 'EXPORT', status: 'IN_PROGRESS', recordedInTenantId: tenantA },
        })).id;
        ctx = makeRequestContext(Role.ADMIN, { tenantId: tenantA, tenantSlug: tA.slug, userId: randomUUID() });
    });

    afterAll(async () => {
        await prisma.dataSubjectRequest.deleteMany({ where: { id: requestId } });
        await deleteAuditRowsForTenants(prisma, [tenantA, tenantB]);
        await prisma.$transaction(async (tx: typeof prisma) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const id of [tenantA, tenantB]) {
                await tx.$executeRawUnsafe(`DELETE FROM "CrmSuppression" WHERE "tenantId" = $1`, id);
                await tx.$executeRawUnsafe(`DELETE FROM "CrmTimelineEvent" WHERE "tenantId" = $1`, id);
                await tx.$executeRawUnsafe(`DELETE FROM "CrmPerson" WHERE "tenantId" = $1`, id);
            }
        });
        await prisma.user.deleteMany({ where: { id: seller } });
        await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    });

    it('finds the contact, its timeline and its suppression by the hash, in this workspace only', async () => {
        const { CRM: crm } = await readModulePersonSections(ctx, requestId);
        const table = (model: string, column: string) => crm?.tables.find((t) => t.model === model && t.column === column);

        expect(table('CrmPerson', 'id')?.rows.map((r) => r.id)).toEqual([contact]);
        expect(table('CrmPerson', 'id')?.rows[0]).not.toHaveProperty('emailHash');
        expect(table('CrmTimelineEvent', 'personId')?.rows).toHaveLength(1);
        expect(table('CrmSuppression', 'contactHash')?.rows.map((r) => r.tenantId)).toEqual([tenantA]);
        const everyId = crm!.tables.flatMap((t) => t.rows.map((r) => r.id));
        expect(everyId).not.toContain(otherContact);
    });

    it('refuses an API key', async () => {
        await expect(readModulePersonSections({ ...ctx, apiKeyId: 'k1' }, requestId)).rejects.toMatchObject({ status: 403 });
    });
});
