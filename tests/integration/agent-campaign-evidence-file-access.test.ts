/**
 * The evidence file of an AGENT recertification campaign lists registered
 * agents, their owners and their grants, so it is served to the campaign's
 * reviewer and to a holder of `admin.agent_registry`, whichever door is used:
 * the campaign's own route or the evidence register's download. The Evidence
 * record stays listable, and a member campaign's file keeps the register's
 * ordinary rule.
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-agent-campaign-evidence-file';

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { hashForLookup } from '@/lib/security/encryption';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { downloadEvidenceFile, getEvidence, listEvidence, uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { KNOWLEDGE_CITATIONS, KNOWLEDGE_SOURCES } from '@/app-layer/services/knowledge-sources';
import { runInTenantContext } from '@/lib/db-context';

const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const TAG = `acef-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${TAG}`;
const users: Record<'owner' | 'reviewer' | 'editor' | 'reader' | 'auditor', string> = {
    owner: '', reviewer: '', editor: '', reader: '', auditor: '',
};
const ROLES: Record<keyof typeof users, Role> = {
    owner: Role.OWNER, reviewer: Role.EDITOR, editor: Role.EDITOR, reader: Role.READER, auditor: Role.AUDITOR,
};
const as = (who: keyof typeof users) =>
    makeRequestContext(ROLES[who], { tenantId: TENANT, tenantSlug: TAG, userId: users[who] });

/** One stored evidence file, linked to a control, held by a campaign of `scope`. */
async function campaignEvidence(scope: 'AGENT' | 'ALL_USERS', controlId: string) {
    const ev = await uploadEvidenceFile(
        as('owner'),
        new File([`campaign ${randomUUID()}`], 'campaign.txt', { type: 'text/plain' }),
        { title: `${scope} campaign evidence`, controlId },
    );
    await prisma.fileRecord.update({ where: { id: ev.fileRecord.id }, data: { scanStatus: 'CLEAN' } });
    const agent = scope === 'AGENT' ? await preparerAgent() : null;
    await prisma.accessReview.create({
        data: {
            tenantId: TENANT,
            name: `${scope} campaign`,
            scope,
            status: 'CLOSED',
            reviewerUserId: users.reviewer,
            createdByUserId: users.owner,
            evidenceFileRecordId: ev.fileRecord.id,
            ...(agent ? { preparerAgentId: agent } : {}),
        },
    });
    return { evidenceId: ev.id, fileId: ev.fileRecord.id };
}

async function preparerAgent(): Promise<string> {
    const system = await prisma.aiSystem.create({
        data: { tenantId: TENANT, name: `host ${TAG}`, ownerUserId: users.owner },
    });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: TENANT,
            aiSystemId: system.id,
            name: `preparer ${TAG}`,
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: users.owner,
            status: 'ACTIVE',
        },
    });
    return agent.id;
}

let agentFile: { evidenceId: string; fileId: string };
let memberFile: { evidenceId: string; fileId: string };

beforeAll(async () => {
    if (!DB_AVAILABLE) return;
    await prisma.tenant.create({ data: { id: TENANT, name: TAG, slug: TAG } });
    for (const who of Object.keys(users) as (keyof typeof users)[]) {
        const email = `${TAG}-${who}@example.test`;
        users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({
            data: { tenantId: TENANT, userId: users[who], role: ROLES[who], status: MembershipStatus.ACTIVE },
        });
    }
    const control = await prisma.control.create({ data: { tenantId: TENANT, name: 'Access rights' } });
    agentFile = await campaignEvidence('AGENT', control.id);
    memberFile = await campaignEvidence('ALL_USERS', control.id);
});

afterAll(async () => {
    if (DB_AVAILABLE) {
        const where = { tenantId: TENANT };
        await prisma.accessReview.deleteMany({ where });
        await prisma.registeredAgent.deleteMany({ where });
        await prisma.aiSystem.deleteMany({ where });
        await prisma.evidenceControlLink.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.control.deleteMany({ where });
        await deleteAuditRowsForTenants(prisma, TENANT);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, TENANT);
        });
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.tenant.deleteMany({ where: { id: TENANT } });
    }
    await prisma.$disconnect();
});

describeFn('the evidence file of an agent recertification', () => {
    it.each(['editor', 'reader', 'auditor'] as const)('is refused to a member who may not read its subjects: %s', async (who) => {
        await expect(downloadEvidenceFile(as(who), agentFile.fileId)).rejects.toMatchObject({ status: 403 });
        await expect(
            downloadEvidenceFile(as(who), agentFile.fileId, { purpose: 'preview' }),
        ).rejects.toMatchObject({ status: 403 });
    });

    it('leaves no download on record for a refused read', async () => {
        const before = await prisma.auditLog.count({
            where: { tenantId: TENANT, entityId: agentFile.fileId, action: 'EVIDENCE_DOWNLOADED', userId: users.reader },
        });
        await expect(downloadEvidenceFile(as('reader'), agentFile.fileId)).rejects.toMatchObject({ status: 403 });
        const after = await prisma.auditLog.count({
            where: { tenantId: TENANT, entityId: agentFile.fileId, action: 'EVIDENCE_DOWNLOADED', userId: users.reader },
        });
        expect([before, after]).toEqual([0, 0]);
    });

    it.each(['reviewer', 'owner'] as const)('is served to its reviewer and to a register holder: %s', async (who) => {
        await expect(downloadEvidenceFile(as(who), agentFile.fileId)).resolves.toMatchObject({ mode: 'stream' });
    });

    it('stays refused as an earlier version once the record holds a newer file', async () => {
        const next = await prisma.fileRecord.create({
            data: {
                tenantId: TENANT,
                pathKey: `tenants/${TENANT}/evidence/next-${randomUUID()}.txt`,
                originalName: 'next.txt',
                mimeType: 'text/plain',
                sizeBytes: 1,
                sha256: randomUUID(),
                status: 'STORED',
                uploadedByUserId: users.owner,
                storageProvider: 'local',
                domain: 'evidence',
                scanStatus: 'CLEAN',
                previousFileRecordId: agentFile.fileId,
            },
        });
        await prisma.evidence.update({ where: { id: agentFile.evidenceId }, data: { fileRecordId: next.id } });
        try {
            await expect(downloadEvidenceFile(as('reader'), agentFile.fileId)).rejects.toMatchObject({ status: 403 });
        } finally {
            await prisma.evidence.update({
                where: { id: agentFile.evidenceId },
                data: { fileRecordId: agentFile.fileId },
            });
            await prisma.fileRecord.delete({ where: { id: next.id } });
        }
    });

    it('keeps its record in the register for everybody who reads evidence', async () => {
        const rows = await listEvidence(as('reader'));
        expect(rows.map((r) => r.id)).toContain(agentFile.evidenceId);
        await expect(getEvidence(as('reader'), agentFile.evidenceId)).resolves.toMatchObject({ id: agentFile.evidenceId });
    });

    it('is marked withheld on the record only for a viewer it would be refused to', async () => {
        await expect(getEvidence(as('reader'), agentFile.evidenceId)).resolves.toMatchObject({ fileWithheld: true });
        for (const who of ['reviewer', 'owner'] as const) {
            await expect(getEvidence(as(who), agentFile.evidenceId)).resolves.not.toHaveProperty('fileWithheld');
        }
        await expect(getEvidence(as('reader'), memberFile.evidenceId)).resolves.not.toHaveProperty('fileWithheld');
    });

    it('never enters the knowledge index, and is not cited from it', async () => {
        const saved = process.env.DOC_PARSER_BASE_URL;
        process.env.DOC_PARSER_BASE_URL = 'http://127.0.0.1:5001';
        try {
            const ctx = as('owner');
            const read = (id: string) => runInTenantContext(ctx, (db) => KNOWLEDGE_SOURCES.FileRecord(db, ctx, id));
            await expect(read(agentFile.fileId)).resolves.toEqual({ indexable: false, reason: 'RESTRICTED_FILE' });
            await expect(read(memberFile.fileId)).resolves.toMatchObject({ indexable: true });
            const cited = await runInTenantContext(ctx, (db) =>
                KNOWLEDGE_CITATIONS.FileRecord(db, ctx, [agentFile.fileId, memberFile.fileId]),
            );
            expect([...cited.keys()]).toEqual([memberFile.fileId]);
        } finally {
            if (saved === undefined) delete process.env.DOC_PARSER_BASE_URL;
            else process.env.DOC_PARSER_BASE_URL = saved;
        }
    });
});

describeFn('the evidence file of a member campaign', () => {
    it('keeps the register rule: a reader downloads a file linked to a control', async () => {
        await expect(downloadEvidenceFile(as('reader'), memberFile.fileId)).resolves.toMatchObject({ mode: 'stream' });
    });
});
