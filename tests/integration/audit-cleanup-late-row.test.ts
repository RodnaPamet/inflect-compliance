/**
 * A clean-up of audit rows is final.
 *
 * Five seconds after an audit entry the outbound stream reads the workspace's
 * settings. When nothing else has read a sealed model as that workspace, this
 * read makes the workspace's missing data key, and the write to `Tenant` is
 * audited. A suite whose teardown ran at that moment deleted its audit rows,
 * got a new one, and failed at `tenant.deleteMany` on `AuditLog_tenantId_fkey`
 * with every test passed. The flush is called here in the timer's place.
 */
import { randomUUID } from 'crypto';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { flushAllAuditStreams } from '@/app-layer/events/audit-stream';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('nothing a suite did before its clean-up writes an audit row after it', () => {
    const prisma = prismaTestClient();
    const made: string[] = [];

    /** A workspace without a data key, as a suite makes one, and one entry. */
    async function workspaceWithAnEntry(): Promise<string> {
        const slug = `late-row-${randomUUID().slice(0, 8)}`;
        const { id } = await prisma.tenant.create({ data: { name: slug, slug } });
        made.push(id);
        await appendAuditEntry({
            tenantId: id, userId: null, actorType: 'SYSTEM', entity: 'Project', entityId: 'p', action: 'AUTHZ_DENIED',
        });
        return id;
    }

    const rows = (tenantId: string): Promise<Array<{ action: string; entity: string }>> =>
        prisma.auditLog.findMany({ where: { tenantId }, select: { action: true, entity: true } });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, made);
        await prisma.tenant.deleteMany({ where: { id: { in: made } } });
        await prisma.$disconnect();
    });

    it('when the stream would look at the workspace only later', async () => {
        const id = await workspaceWithAnEntry();
        await deleteAuditRowsForTenants(prisma, id);
        await flushAllAuditStreams();
        expect(await rows(id)).toEqual([]);
    });

    it('when the stream is looking at the workspace already', async () => {
        const id = await workspaceWithAnEntry();
        const looking = flushAllAuditStreams();
        await deleteAuditRowsForTenants(prisma, id);
        await looking;
        expect(await rows(id)).toEqual([]);
    });

    it('and leaves another workspace\'s waiting events alone', async () => {
        const [cleaned, other] = [await workspaceWithAnEntry(), await workspaceWithAnEntry()];
        await deleteAuditRowsForTenants(prisma, cleaned);
        await flushAllAuditStreams();
        expect(await rows(cleaned)).toEqual([]);
        // The look made the other workspace's key, which its trail records.
        expect((await rows(other)).map((row) => row.entity)).toEqual(expect.arrayContaining(['Project', 'Tenant']));
    });
});
