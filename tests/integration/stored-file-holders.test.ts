/**
 * A stored file goes only when nothing else holds it, against a real database
 * and the local storage provider.
 *
 * One `FileRecord` can back many records: uploads are de-duplicated by hash,
 * and several models point at a file by foreign key, by plain id or by storage
 * key. Purging one of them deletes the bytes only when no other is left. The
 * versions a file replaced go with it, under the same rule.
 */
import { Prisma, Role, type PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { purgeEvidence } from '@/app-layer/usecases/evidence';
import { removeRequestTemplate } from '@/app-layer/usecases/evidence-request-templates';
import { finishFileReleases, purgeExpiredEvidenceOlderThan, purgeSoftDeletedOlderThan, releaseAbandonedUploads } from '@/app-layer/jobs/data-lifecycle';
import { FileRepository } from '@/app-layer/repositories/FileRepository';
import { buildTenantObjectKey, getProviderByName } from '@/lib/storage';

const prisma: PrismaClient = prismaTestClient();
const T = 'stored-file-holders-it';
/** An audit firm's client workspace: request templates are the audit edition's (decision 168). */
const FIRM = `${T}-firm`;
const EMAIL = `owner@${T}.test`;
const storage = getProviderByName('local');
const LONG_AGO = new Date(Date.now() - 100 * 86_400_000);

let userId = '';
let requestId = '';
let n = 0;

const ctx = () => makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId });
const exists = (key: string) => storage.head(key).then(() => true, () => false);

/** The file's record as stored, soft-deleted or not. */
async function recordOf(id: string) {
    const [row] = await prisma.$queryRaw<Array<{ status: string; deletedAt: Date | null }>>`
        SELECT "status"::text AS status, "deletedAt" FROM "FileRecord" WHERE "id" = ${id}`;
    return row;
}
const attested = (id: string) => prisma.auditLog.count({ where: { tenantId: T, entity: 'FileRecord', entityId: id, action: 'DATA_PURGED' } });

interface Stored { id: string; pathKey: string }

async function storedFile(): Promise<Stored> {
    n += 1;
    const name = `file-${n}.txt`;
    const pathKey = buildTenantObjectKey(T, 'evidence', name);
    await storage.write(pathKey, Buffer.from(name));
    const { id } = await prisma.fileRecord.create({
        data: {
            tenantId: T, pathKey, originalName: name, mimeType: 'text/plain', sizeBytes: name.length,
            sha256: `${T}-${n}`, status: 'STORED', scanStatus: 'CLEAN', storageProvider: 'local', domain: 'evidence',
            uploadedByUserId: userId,
        },
    });
    return { id, pathKey };
}

async function deletedEvidence(file: Stored, deletedAt: Date | null = LONG_AGO): Promise<string> {
    const { id } = await prisma.evidence.create({
        data: { tenantId: T, type: 'FILE', title: 'Holder', content: file.pathKey, fileRecordId: file.id, deletedAt },
    });
    return id;
}

/** Insert past the triggers and foreign keys of records that need a whole CRM history behind them. */
async function insertBare(sql: Prisma.Sql) {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        await tx.$executeRaw(sql);
    });
}

const HOLDERS: ReadonlyArray<[string, (f: Stored) => Promise<unknown>]> = [
    ['a vendor document', async (f) => {
        const vendor = await prisma.vendor.create({ data: { tenantId: T, name: `Vendor ${n}` } });
        await prisma.vendorDocument.create({ data: { tenantId: T, vendorId: vendor.id, type: 'OTHER', fileId: f.id, uploadedByUserId: userId } });
    }],
    ['a control', async (f) => {
        const control = await prisma.control.create({ data: { tenantId: T, name: `Control ${n}`, code: `SFH-${n}` } });
        await prisma.controlEvidenceLink.create({ data: { tenantId: T, controlId: control.id, kind: 'FILE', fileId: f.id, createdByUserId: userId } });
    }],
    ['an evidence request template', (f) => prisma.auditEvidenceRequestTemplate.create({ data: { tenantId: T, requestId, fileRecordId: f.id, addedByUserId: userId } })],
    ['a client item', (f) => prisma.auditEvidenceRequestClientItem.create({ data: { tenantId: T, requestId, kind: 'FILE', title: 'Item', fileRecordId: f.id, addedByUserId: userId } })],
    ['an external assessment', async (f) => {
        const a = await prisma.nis2ExternalAssessment.create({ data: { tenantId: T, title: 'External' } });
        await prisma.nis2ExternalAssessmentFile.create({ data: { tenantId: T, assessmentId: a.id, fileRecordId: f.id, originalName: 'x' } });
    }],
    ['a deleted evidence row that can still be restored', (f) => deletedEvidence(f, new Date())],
    ['an evidence row naming its storage key', (f) => prisma.evidence.create({ data: { tenantId: T, type: 'FILE', title: 'By key', content: f.pathKey } })],
    ['a module record the person purging cannot see', (f) => insertBare(Prisma.sql`
        INSERT INTO "CrmQuoteDocument" ("id","tenantId","quoteId","revisionId","locale","templateVersion","contentHash","fileRecordId","sha256","sizeBytes","renderedByUserId")
        VALUES (${`crm-doc-${n}`}, ${T}, 'q', ${`rev-${n}`}, (enum_range(NULL::"CrmQuoteDocumentLocale"))[1], 'crm-quote/1', ${'a'.repeat(64)}, ${f.id}, ${'b'.repeat(64)}, 1, ${userId})`)],
];

async function clear() {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        for (const t of [
            'CrmQuoteDocument', 'VendorDocument', 'Vendor', 'ControlEvidenceLink', 'Control', 'TrustCenterDocument', 'TrustCenter',
            'AuditEvidenceRequestTemplate', 'AuditEvidenceRequestClientItem', 'AuditEvidenceRequestRequester', 'AuditEvidenceRequest', 'Audit',
            'Nis2ExternalAssessmentFile', 'Nis2ExternalAssessment', 'Evidence', 'FileRecord', 'TenantMembership',
        ]) {
            await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = $1`, T);
        }
    });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = $1', T);
    await prisma.organization.deleteMany({ where: { id: FIRM } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: FIRM, name: 'Audit firm', slug: FIRM, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: FIRM } });
    userId = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL), name: 'Owner' } })).id;
    await prisma.tenantMembership.create({ data: { tenantId: T, userId, role: Role.OWNER } });
    const audit = await prisma.audit.create({ data: { tenantId: T, title: 'Audit', status: 'IN_PROGRESS' } });
    requestId = (await prisma.auditEvidenceRequest.create({ data: { tenantId: T, auditId: audit.id, number: 1, title: 'Request', createdByUserId: userId } })).id;
    await prisma.auditEvidenceRequestRequester.create({ data: { tenantId: T, requestId, userId } });
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('purging evidence', () => {
    it('deletes the bytes and closes the record when nothing else holds the file', async () => {
        const file = await storedFile();
        await purgeEvidence(ctx(), await deletedEvidence(file));

        expect(await exists(file.pathKey)).toBe(false);
        expect(await recordOf(file.id)).toEqual({ status: 'DELETED', deletedAt: expect.any(Date) });
        expect(await attested(file.id)).toBe(1);
    });

    it.each(HOLDERS)('keeps the file while %s holds it', async (_label, hold) => {
        const file = await storedFile();
        await hold(file);
        await purgeEvidence(ctx(), await deletedEvidence(file));

        expect(await exists(file.pathKey)).toBe(true);
        expect(await recordOf(file.id)).toEqual({ status: 'STORED', deletedAt: null });
        expect(await attested(file.id)).toBe(0);
    });

    it.each(HOLDERS)('the daily purge keeps the file while %s holds it', async (_label, hold) => {
        const file = await storedFile();
        await hold(file);
        const evidenceId = await deletedEvidence(file);
        await purgeSoftDeletedOlderThan({ tenantId: T });

        expect(await prisma.evidence.count({ where: { id: evidenceId } })).toBe(0);
        expect(await exists(file.pathKey)).toBe(true);
        expect((await recordOf(file.id)).status).toBe('STORED');
    });

    it('frees a file two purged rows shared', async () => {
        const file = await storedFile();
        await deletedEvidence(file);
        await deletedEvidence(file);
        await purgeSoftDeletedOlderThan({ tenantId: T });
        expect(await exists(file.pathKey)).toBe(false);
    });
});

describe('the older versions of a purged file', () => {
    /** Stored files, oldest first, each naming the one it replaced. */
    async function versions(count: number): Promise<Stored[]> {
        const files: Stored[] = [];
        for (let i = 0; i < count; i += 1) {
            const file = await storedFile();
            if (i > 0) await replaces(file, files[i - 1]);
            files.push(file);
        }
        return files;
    }
    const replaces = (newer: Stored, older: Stored) =>
        prisma.fileRecord.update({ where: { id: newer.id }, data: { previousFileRecordId: older.id } });
    const kept = async (files: Stored[]) => Promise.all(files.map(async (f) => {
        const bytes = await exists(f.pathKey);
        expect(await recordOf(f.id)).toEqual(bytes ? { status: 'STORED', deletedAt: null } : { status: 'DELETED', deletedAt: expect.any(Date) });
        expect(await attested(f.id)).toBe(bytes ? 0 : 1);
        return bytes;
    }));

    const PURGES: ReadonlyArray<[string, (evidenceId: string) => Promise<unknown>]> = [
        ['an administrator', (id) => purgeEvidence(ctx(), id)],
        ['the daily purge of deleted evidence', () => purgeSoftDeletedOlderThan({ tenantId: T })],
        ['the daily purge of evidence past its retention', async (id) => {
            await prisma.$executeRaw`UPDATE "Evidence" SET "deletedAt" = NULL, "isArchived" = true, "expiredAt" = ${new Date(Date.now() - 400 * 86_400_000)} WHERE "id" = ${id}`;
            return purgeExpiredEvidenceOlderThan({ tenantId: T });
        }],
    ];

    it.each(PURGES)('go with it when %s purges the evidence', async (_who, purge) => {
        const files = await versions(3);
        await purge(await deletedEvidence(files[2]));
        expect(await kept(files)).toEqual([false, false, false]);
    });

    it.each(PURGES)('stay from the one another record holds, when %s purges the evidence', async (_who, purge) => {
        const files = await versions(4);
        await HOLDERS[0][1](files[1]);
        await purge(await deletedEvidence(files[3]));
        expect(await kept(files)).toEqual([true, true, false, false]);
    });

    it('stay while other evidence shows the newest', async () => {
        const files = await versions(2);
        await deletedEvidence(files[1], new Date());
        await purgeEvidence(ctx(), await deletedEvidence(files[1]));
        expect(await kept(files)).toEqual([true, true]);
    });

    it('stay while another file that replaced them is live', async () => {
        const files = await versions(2);
        const branch = await storedFile();
        await replaces(branch, files[0]);
        const other = await deletedEvidence(branch);
        await purgeEvidence(ctx(), await deletedEvidence(files[1]));
        expect(await kept([...files, branch])).toEqual([true, false, true]);

        await purgeEvidence(ctx(), other);
        expect(await kept([...files, branch])).toEqual([false, false, false]);
    });

    it('go with the last record that held the file that replaced them', async () => {
        const files = await versions(2);
        const template = await prisma.auditEvidenceRequestTemplate.create({ data: { tenantId: T, requestId, fileRecordId: files[1].id, addedByUserId: userId } });
        await purgeEvidence(ctx(), await deletedEvidence(files[1]));
        expect(await kept(files)).toEqual([true, true]);

        await removeRequestTemplate(ctx(), requestId, template.id);
        expect(await kept(files)).toEqual([false, false]);
    });

    it('go when the versions name each other in a circle', async () => {
        const files = await versions(2);
        await replaces(files[0], files[1]);
        await purgeEvidence(ctx(), await deletedEvidence(files[1]));
        expect(await kept(files)).toEqual([false, false]);
    });

    it('go in two passes when there are more than one claim follows', async () => {
        const files = await versions(103);
        await purgeEvidence(ctx(), await deletedEvidence(files[102]));
        expect((await kept(files)).filter(Boolean)).toHaveLength(2);

        await prisma.$executeRaw`UPDATE "FileRecord" SET "deletedAt" = ${LONG_AGO} WHERE "id" = ANY(${files.map((f) => f.id)}) AND "status" = 'DELETED'`;
        await purgeSoftDeletedOlderThan({ tenantId: T });
        expect(await kept(files.slice(0, 2))).toEqual([false, false]);
        expect(await recordOf(files[2].id)).toBeUndefined();
    });

    it('go with the record of a file whose bytes went before them', async () => {
        const files = await versions(2);
        await prisma.$executeRaw`UPDATE "FileRecord" SET "status" = 'DELETED', "deletedAt" = ${LONG_AGO} WHERE "id" = ${files[1].id}`;
        await purgeSoftDeletedOlderThan({ tenantId: T });
        expect(await recordOf(files[1].id)).toBeUndefined();
        expect(await kept([files[0]])).toEqual([false]);
    });
});

describe('a file attached while it is being purged', () => {
    it('waits for the attaching transaction, then keeps the file', async () => {
        const file = await storedFile();
        const evidenceId = await deletedEvidence(file);
        const vendor = await prisma.vendor.create({ data: { tenantId: T, name: `Vendor ${n}` } });

        let purge: Promise<unknown> = Promise.resolve();
        await prisma.$transaction(async (tx) => {
            expect(await FileRepository.holdForAttach(tx, T, [file.id])).toBe(true);
            let done = false;
            purge = purgeEvidence(ctx(), evidenceId).finally(() => { done = true; });
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(done).toBe(false);
            await tx.vendorDocument.create({ data: { tenantId: T, vendorId: vendor.id, type: 'OTHER', fileId: file.id, uploadedByUserId: userId } });
        });
        await purge;

        expect(await exists(file.pathKey)).toBe(true);
        expect((await recordOf(file.id)).status).toBe('STORED');
    });

    it('refuses to attach, or to reuse for the same bytes, a file already purged', async () => {
        const file = await storedFile();
        const sha256 = `${T}-${n}`;
        await purgeEvidence(ctx(), await deletedEvidence(file));

        await prisma.$transaction(async (tx) => {
            expect(await FileRepository.holdForAttach(tx, T, [file.id])).toBe(false);
            expect(await FileRepository.findBySha256(tx, T, sha256)).toBeNull();
        });
    });
});

describe('an upload that never finished', () => {
    const DAYS = 86_400_000;
    async function unfinished(status: 'PENDING' | 'FAILED', data: { scanStatus?: string; createdAt?: Date } = {}): Promise<Stored> {
        const file = await storedFile();
        await prisma.fileRecord.update({
            where: { id: file.id },
            data: { status, scanStatus: 'PENDING', createdAt: new Date(Date.now() - 2 * DAYS), ...data },
        });
        return file;
    }

    it('goes after a day, unless something holds it, it was found infected, or it is stored', async () => {
        const pending = await unfinished('PENDING');
        const failed = await unfinished('FAILED');
        const recent = await unfinished('PENDING', { createdAt: new Date() });
        const infected = await unfinished('FAILED', { scanStatus: 'INFECTED' });
        const held = await unfinished('FAILED');
        await deletedEvidence(held, null);
        const stored = await storedFile();
        await prisma.fileRecord.update({ where: { id: stored.id }, data: { createdAt: new Date(Date.now() - 2 * DAYS) } });

        expect(await releaseAbandonedUploads({ tenantId: T, dryRun: true })).toEqual({ deleted: 0, held: 0, failed: 0 });
        expect(await exists(pending.pathKey)).toBe(true);

        expect(await releaseAbandonedUploads({ tenantId: T })).toEqual({ deleted: 2, held: 1, failed: 0 });
        for (const gone of [pending, failed]) {
            expect(await exists(gone.pathKey)).toBe(false);
            expect(await recordOf(gone.id)).toEqual({ status: 'DELETED', deletedAt: expect.any(Date) });
            expect(await attested(gone.id)).toBe(1);
        }
        for (const [kept, status] of [[recent, 'PENDING'], [infected, 'FAILED'], [held, 'FAILED'], [stored, 'STORED']] as const) {
            expect(await exists(kept.pathKey)).toBe(true);
            expect(await recordOf(kept.id)).toEqual({ status, deletedAt: null });
        }
        expect(await releaseAbandonedUploads({ tenantId: T })).toEqual({ deleted: 0, held: 1, failed: 0 });
    });
});

describe('when the storage provider refuses the delete', () => {
    it('leaves the file owed, attests nothing, and the daily job finishes it', async () => {
        const file = await storedFile();
        const down = jest.spyOn(storage, 'delete').mockRejectedValue(new Error('AccessDenied'));
        await purgeEvidence(ctx(), await deletedEvidence(file));

        expect(await exists(file.pathKey)).toBe(true);
        expect(await recordOf(file.id)).toEqual({ status: 'DELETED', deletedAt: null });
        expect(await attested(file.id)).toBe(0);

        down.mockRestore();
        const later = new Date(Date.now() + 60 * 60_000);
        expect(await finishFileReleases({ tenantId: T, now: later, dryRun: true })).toEqual({ deleted: 0, held: 0, failed: 0 });
        expect(await exists(file.pathKey)).toBe(true);
        expect(await finishFileReleases({ tenantId: T, now: later })).toEqual({ deleted: 1, held: 0, failed: 0 });
        expect(await exists(file.pathKey)).toBe(false);
        expect(await recordOf(file.id)).toEqual({ status: 'DELETED', deletedAt: expect.any(Date) });
        expect(await attested(file.id)).toBe(1);
        expect(await finishFileReleases({ tenantId: T, now: later })).toEqual({ deleted: 0, held: 0, failed: 0 });
    });

    it('treats an object that is already absent as deleted', async () => {
        const file = await storedFile();
        jest.spyOn(storage, 'delete').mockRejectedValue(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }));
        await purgeEvidence(ctx(), await deletedEvidence(file));
        expect(await recordOf(file.id)).toEqual({ status: 'DELETED', deletedAt: expect.any(Date) });
    });

    it.each([
        ['an unresolved host', Object.assign(new Error('getaddrinfo ENOTFOUND bucket.example.test'), { code: 'ENOTFOUND' })],
        ['a missing bucket', Object.assign(new Error('The specified bucket was not found'), { name: 'NoSuchBucket' })],
    ])('leaves the file owed on %s', async (_what, failure) => {
        const file = await storedFile();
        jest.spyOn(storage, 'delete').mockRejectedValue(failure);
        await purgeEvidence(ctx(), await deletedEvidence(file));
        expect(await recordOf(file.id)).toEqual({ status: 'DELETED', deletedAt: null });
        expect(await attested(file.id)).toBe(0);
    });
});

describe('the daily purge of a soft-deleted file record', () => {
    const softDelete = (file: Stored) => prisma.$executeRaw`UPDATE "FileRecord" SET "deletedAt" = ${LONG_AGO} WHERE "id" = ${file.id}`;
    const swept = async () => (await purgeSoftDeletedOlderThan({ tenantId: T })).find((r) => r.model === 'FileRecord');

    it('takes the bytes with the record', async () => {
        const file = await storedFile();
        await softDelete(file);
        await swept();
        expect(await recordOf(file.id)).toBeUndefined();
        expect(await exists(file.pathKey)).toBe(false);
    });

    it('leaves both while something holds the file, and reports it', async () => {
        const file = await storedFile();
        await HOLDERS[0][1](file);
        await softDelete(file);
        expect(await swept()).toMatchObject({ blocked: 1 });
        expect((await recordOf(file.id)).status).toBe('STORED');
        expect(await exists(file.pathKey)).toBe(true);
    });
});

describe('removing a request template', () => {
    it('keeps the file while a vendor document holds it', async () => {
        const file = await storedFile();
        const template = await prisma.auditEvidenceRequestTemplate.create({ data: { tenantId: T, requestId, fileRecordId: file.id, addedByUserId: userId } });
        await HOLDERS[0][1](file);
        await removeRequestTemplate(ctx(), requestId, template.id);

        expect(await prisma.auditEvidenceRequestTemplate.count({ where: { id: template.id } })).toBe(0);
        expect(await exists(file.pathKey)).toBe(true);
    });
});
