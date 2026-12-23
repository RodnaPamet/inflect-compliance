/**
 * An upload whose row was refused leaves no file behind, against a real
 * database and the local storage provider.
 *
 * The bytes reach storage before the transaction that names them. When that
 * transaction's work is refused, nothing was committed and the bytes go. When
 * the work ran to its end and the commit is what failed, this call cannot know
 * whether the row exists, so the bytes stay: a file is never deleted on a guess.
 */
// STORAGE_PROVIDER defaults to "s3" in env.ts. Set before the storage singleton is constructed.
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-upload-refused-keeps-no-file';

import { Role, type PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { FileRepository } from '@/app-layer/repositories/FileRepository';
import { storeScannedUpload } from '@/app-layer/services/scanned-upload';
import { replaceEvidenceFile, uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { addRequestTemplate } from '@/app-layer/usecases/evidence-request-templates';
import { getStorageProvider } from '@/lib/storage';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(60_000);

const T = 'upload-refused-it';
/** An audit firm's client workspace: request templates are the audit edition's (decision 168). */
const FIRM = `${T}-firm`;
const EMAIL = `owner@${T}.test`;
const storage = getStorageProvider();
let userId = '';
let requestId = '';
let evidenceId = '';
let n = 0;

const ctx = () => makeRequestContext('OWNER', { tenantId: T, tenantSlug: T, userId });
/** Different bytes each time, so no upload is de-duplicated. */
const file = () => new File([`bytes ${(n += 1)}`], `file-${n}.txt`, { type: 'text/plain' });
const exists = (key: string) => storage.head(key).then(() => true, () => false);

const UPLOADS: ReadonlyArray<[string, () => Promise<unknown>]> = [
    ['an evidence upload', () => uploadEvidenceFile(ctx(), file(), {})],
    ['a replacement of an evidence file', () => replaceEvidenceFile(ctx(), evidenceId, file())],
    ['an upload kept outside the evidence register', () => storeScannedUpload(ctx(), file())],
    ['a template for an evidence request', () => addRequestTemplate(ctx(), requestId, file())],
];

/** This workspace's new file rows are refused: as they are written, or when the transaction commits. */
async function refuseFileRows(when: 'on insert' | 'at commit') {
    await prisma.$executeRawUnsafe(
        `CREATE FUNCTION urkf_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`,
    );
    const timing = when === 'on insert'
        ? 'CREATE TRIGGER urkf_refuse BEFORE INSERT ON "FileRecord"'
        : 'CREATE CONSTRAINT TRIGGER urkf_refuse AFTER INSERT ON "FileRecord" DEFERRABLE INITIALLY DEFERRED';
    await prisma.$executeRawUnsafe(`${timing} FOR EACH ROW WHEN (NEW."tenantId" = '${T}') EXECUTE FUNCTION urkf_refuse()`);
}
const allowFileRows = () => prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS urkf_refuse() CASCADE');

/** The keys an upload stored, once it has been refused. */
async function refused(upload: () => Promise<unknown>): Promise<string[]> {
    const write = jest.spyOn(storage, 'write');
    await expect(upload()).rejects.toThrow();
    return write.mock.calls.map(([key]) => key);
}

async function clear() {
    await allowFileRows();
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        for (const t of ['AuditEvidenceRequestTemplate', 'AuditEvidenceRequestRequester', 'AuditEvidenceRequest', 'Audit', 'Evidence', 'FileRecord', 'TenantMembership']) {
            await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = $1`, T);
        }
    });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = $1', T);
    await prisma.organization.deleteMany({ where: { id: FIRM } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
    await storage.deletePrefix(`tenants/${T}/`);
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
    evidenceId = (await uploadEvidenceFile(ctx(), file(), {})).id;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await allowFileRows();
});

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('an upload whose row is refused', () => {
    it.each(UPLOADS)('%s keeps no file', async (_label, upload) => {
        await refuseFileRows('on insert');
        const stored = await refused(upload);
        expect(stored).toHaveLength(1);
        expect(await exists(stored[0])).toBe(false);
    });

    it('an upload onto a control that is not there keeps no file', async () => {
        const stored = await refused(() => uploadEvidenceFile(ctx(), file(), { controlIds: ['no-such-control'] }));
        expect(stored).toHaveLength(1);
        expect(await exists(stored[0])).toBe(false);
    });

    it('one refused by the look-up between the write and the row keeps no file', async () => {
        jest.spyOn(FileRepository, 'findBySha256').mockRejectedValueOnce(new Error('the look-up failed'));
        const stored = await refused(() => uploadEvidenceFile(ctx(), file(), {}));
        expect(stored).toHaveLength(1);
        expect(await exists(stored[0])).toBe(false);
    });
});

describe('an upload whose commit failed', () => {
    it.each(UPLOADS)('%s keeps its file, because its row may exist', async (_label, upload) => {
        await refuseFileRows('at commit');
        const stored = await refused(upload);
        expect(stored).toHaveLength(1);
        expect(await exists(stored[0])).toBe(true);
    });
});

describe('an upload that is recorded', () => {
    it.each(UPLOADS)('%s keeps its file', async (_label, upload) => {
        const write = jest.spyOn(storage, 'write');
        await upload();
        expect(await exists(write.mock.calls[0][0])).toBe(true);
    });
});
