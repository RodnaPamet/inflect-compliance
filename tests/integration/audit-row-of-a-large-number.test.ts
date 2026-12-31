/**
 * A change of a BigInt column has its audit row.
 *
 * `JSON.stringify` refuses a BigInt, so the row of every such change was lost: the change
 * stood, a line in the log said that its audit row could not be written, and the trail
 * said nothing of it (an agent's spending limits, the space a workspace's files take). A
 * number is kept as a number while JavaScript holds it exactly, and as its digits beyond
 * that.
 */
import type { PrismaClient } from '@prisma/client';

import { appendAuditEntry, verifyAuditChain } from '@/lib/audit/audit-writer';
import { appendOrgAuditEntry, verifyOrgAuditChain } from '@/lib/audit/org-audit-writer';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const SUFFIX = `audit-large-${Date.now()}`;
const megabytes = (n: number) => n * 1024 * 1024;
/** One more than JavaScript counts exactly. */
const BEYOND = BigInt('9007199254740993');

describeFn('the audit row of a change to a BigInt column', () => {
    let prisma: PrismaClient;
    let tenantId = '';
    let organizationId = '';
    let userId = '';

    beforeAll(async () => {
        prisma = prismaTestClient();
        tenantId = (await prisma.tenant.create({ data: { name: 'Large', slug: `${SUFFIX}-t` } })).id;
        const email = `${SUFFIX}@example.invalid`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        organizationId = (await prisma.organization.create({ data: { name: 'Large', slug: `${SUFFIX}-o` } })).id;
    });
    afterAll(async () => {
        await prisma.tenantFileSettings.deleteMany({ where: { tenantId } });
        await deleteAuditRowsForTenants(prisma, tenantId);
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, organizationId);
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    /** Somebody at work in the module, whose tables hold the sizes. */
    const ctxOf = () => makeRequestContext('ADMIN', { tenantId, tenantSlug: `${SUFFIX}-t`, userId, heldModules: ['PM'], appPermissions: withModuleRoles(getPermissionsForRole('ADMIN'), { PM: 'ADMIN' }) });
    const rowsOf = (entity: string) =>
        prisma.auditLog.findMany({ where: { tenantId, entity }, orderBy: { createdAt: 'asc' }, select: { action: true, detailsJson: true, diffJson: true } });

    it('is written by the database layer itself, with what changed and to what', async () => {
        await runInTenantContext(ctxOf(), (db) => db.tenantFileSettings.create({ data: { tenantId, maxFileBytes: BigInt(megabytes(25)) } }));
        await runInTenantContext(ctxOf(), (db) => db.tenantFileSettings.update({ where: { tenantId }, data: { maxFileBytes: BigInt(megabytes(50)), maxWorkspaceBytes: BEYOND } }));

        const rows = await rowsOf('TenantFileSettings');
        expect(rows.map((r) => r.action)).toEqual(['CREATE', 'UPDATE']);
        expect(rows[1].diffJson).toMatchObject({
            changedFields: expect.arrayContaining(['maxFileBytes', 'maxWorkspaceBytes']),
            before: { maxFileBytes: megabytes(25) },
            after: { maxFileBytes: megabytes(50), maxWorkspaceBytes: '9007199254740993' },
        });
    });

    it('and says that a number changed only when it did, however the write spelt it', async () => {
        await runInTenantContext(ctxOf(), (db) => db.tenantFileSettings.update({ where: { tenantId }, data: { maxFileBytes: megabytes(50), attachmentsOn: false } }));
        const rows = await rowsOf('TenantFileSettings');
        expect(rows.at(-1)?.diffJson).toMatchObject({ changedFields: ['attachmentsOn'] });
    });

    it('and both chains still verify with such a number in every part of a row', async () => {
        const holds = { size: BigInt(5), beyond: BEYOND };
        await appendAuditEntry({
            tenantId, userId: null, actorType: 'SYSTEM', entity: 'Large', entityId: 'one', action: 'CREATE', details: null,
            detailsJson: { category: 'custom', ...holds }, metadataJson: holds, diffJson: holds, recordIds: holds,
        });
        await appendOrgAuditEntry({ organizationId, actorUserId: null, action: 'ORG_MEMBER_ADDED', detailsJson: holds });
        expect((await rowsOf('Large'))[0]).toMatchObject({ detailsJson: { size: 5, beyond: '9007199254740993' }, diffJson: { size: 5 } });
        expect(await verifyAuditChain(tenantId)).toMatchObject({ valid: true });
        expect(await verifyOrgAuditChain(organizationId)).toMatchObject({ valid: true });
    });
});
