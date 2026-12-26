/**
 * A file larger than an Int can hold, end to end against a real database:
 * `FileRecord.sizeBytes` and `Evidence.fileSize` are written by the upload,
 * read back, summed, serialised by the evidence API, sent as the download's
 * length, exported, copied into the register by an acceptance and recorded in
 * a hash chain that still verifies.
 *
 * The storage provider writes the few real bytes and REPORTS the large size,
 * which is the only part of a 5 TB file a test cannot hold.
 */
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

const mockCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getTenantCtx: () => mockCtx(),
}));

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { verifyAuditChain } from '@/lib/audit';
import { getStorageProvider, resetStorageProvider } from '@/lib/storage';
import { uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import {
    createEvidenceRequest,
    openEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { submitClientEvidenceRequest, uploadClientRequestFile } from '@/app-layer/usecases/client-evidence-requests';
import {
    exportClientEvidenceRequestsWorkbook,
    exportEvidenceRequestsWorkbook,
} from '@/app-layer/usecases/evidence-request-export';
import * as evidenceRoute from '@/app/api/t/[tenantSlug]/evidence/[id]/route';
import * as versionsRoute from '@/app/api/t/[tenantSlug]/evidence/[id]/file-versions/route';
import * as metricsRoute from '@/app/api/t/[tenantSlug]/evidence/metrics/route';
import * as downloadRoute from '@/app/api/t/[tenantSlug]/evidence/files/[fileId]/download/route';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const T = 'file-sizes-it';
const ORG = 'file-sizes-it-org';
const EMAIL = '@file-sizes-it.test';
const THREE_GB = 3_000_000_000;
const FIVE_TB = 5 * 1024 ** 4;

const ctx: Record<string, RequestContext> = {};
const uploaded: Record<string, { id: string; fileRecordId: string }> = {};
let requestId = '';

async function clear() {
    for (const model of [
        'auditEvidenceRequestClientItem', 'notificationOutbox', 'notification', 'auditEvidenceRequest',
        'auditEvidenceRequestSequence', 'evidenceReview', 'evidence', 'fileRecord', 'audit', 'tenantMembership',
    ] as const) {
        await (prisma[model] as unknown as { deleteMany(a: unknown): Promise<unknown> }).deleteMany({ where: { tenantId: T } });
    }
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: ['auditor', 'client'].map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    const client = role === Role.CLIENT ? { clientLevel: 'CONTRIBUTOR' as const } : {};
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: u.id, role, ...client } });
    ctx[key] = makeRequestContext(role, {
        tenantId: T, tenantSlug: T, userId: u.id,
        ...(role === Role.CLIENT ? { client: { level: 'CONTRIBUTOR' } } : {}),
    });
}

/** The next write stores its bytes and reports this size. */
function nextWriteReports(sizeBytes: number) {
    const provider = getStorageProvider();
    const write = provider.write.bind(provider);
    jest.spyOn(provider, 'write').mockImplementationOnce(async (...args) => ({ ...(await write(...args)), sizeBytes }));
}

const request = () => new NextRequest('http://localhost/x');
const get = async (route: { GET: unknown }, params: Record<string, string>): Promise<Response> =>
    (route.GET as (r: NextRequest, a: { params: Promise<Record<string, string>> }) => Promise<Response>)(request(), {
        params: Promise.resolve({ tenantSlug: T, ...params }),
    });

/** How the documents sheet shows the cell holding this value: its number format ("1" is the format "0") and its column's width. */
async function shownAs(bytes: Uint8Array, value: number) {
    const zip = await JSZip.loadAsync(bytes);
    const sheet = await zip.file('xl/worksheets/sheet2.xml')!.async('string');
    const styles = await zip.file('xl/styles.xml')!.async('string');
    const cell = new RegExp(`<c r="([A-Z])\\d+"(?: s="(\\d+)")?><v>${value}</v></c>`).exec(sheet)!;
    const formats = [...styles.split('<cellXfs')[1].matchAll(/<xf numFmtId="(\d+)"/g)].map((m) => m[1]);
    const widths = [...sheet.matchAll(/<col [^>]*width="(\d+)"/g)].map((m) => Number(m[1]));
    return { format: formats[Number(cell[2] ?? 0)], width: widths[cell[1].charCodeAt(0) - 65] };
}

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    resetStorageProvider();
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: ORG } });
    await member('auditor', Role.ADMIN);
    await member('client', Role.CLIENT);
    mockCtx.mockImplementation(async () => ctx.auditor);

    for (const [name, size] of [['three', THREE_GB], ['five', FIVE_TB]] as const) {
        nextWriteReports(size);
        const made = await uploadEvidenceFile(ctx.auditor, new File([name], `${name}.txt`, { type: 'text/plain' }), { title: name });
        uploaded[name] = { id: made.id, fileRecordId: made.fileRecordId! };
    }

    const auditId = (await prisma.audit.create({ data: { tenantId: T, title: 'FY2026', status: 'IN_PROGRESS' } })).id;
    requestId = (
        await createEvidenceRequest(ctx.auditor, { auditId, title: 'Ledger', requesteeIds: [ctx.client.userId], requesterIds: [ctx.auditor.userId] })
    ).id;
    await openEvidenceRequests(ctx.auditor, { requestIds: [requestId], notifyByEmail: false });
    nextWriteReports(FIVE_TB);
    await uploadClientRequestFile(ctx.client, requestId, new File(['ledger'], 'ledger.txt', { type: 'text/plain' }), {});
}, 60_000);

afterAll(async () => {
    jest.restoreAllMocks();
    await clear();
    await prisma.$disconnect();
});

describe('a file over 2 GiB', () => {
    it.each([['three', THREE_GB], ['five', FIVE_TB]])('%s: the API answers the exact size as a number', async (name, size) => {
        const body = await (await get(evidenceRoute, { id: uploaded[name].id })).json();
        expect(body.fileSize).toBe(size);
        expect(body.fileRecord.sizeBytes).toBe(size);
        const versions = await (await get(versionsRoute, { id: uploaded[name].id })).json();
        expect(versions.versions[0].sizeBytes).toBe(size);
    });

    it('is summed in the storage metrics', async () => {
        const body = await (await get(metricsRoute, {})).json();
        expect(body.totalBytesStored).toBe(THREE_GB + 2 * FIVE_TB);
        expect(body.totalBytesFormatted).toBe('10.0 TB');
    });

    it("is the download's Content-Length", async () => {
        await prisma.fileRecord.update({ where: { id: uploaded.five.fileRecordId }, data: { scanStatus: 'CLEAN' } });
        const res = await get(downloadRoute, { fileId: uploaded.five.fileRecordId });
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Length')).toBe('5497558138880');
        await res.body?.cancel();
    });

    it("is exported in full in both sides' Excel file, never with an exponent", async () => {
        const query = { state: {}, search: '', view: 'TEAM', showFinished: true } as const;
        const firm = await exportEvidenceRequestsWorkbook(ctx.auditor, query, 'en');
        const client = await exportClientEvidenceRequestsWorkbook(ctx.client, query, 'bg');
        for (const { bytes } of [firm, client]) {
            const { format, width } = await shownAs(bytes, FIVE_TB);
            expect(format).toBe('1');
            // The largest size the columns admit fits: a number wider than its column shows as ####.
            expect(width).toBeGreaterThan(String(Number.MAX_SAFE_INTEGER).length);
        }
    });

    it('is copied onto the Evidence an acceptance makes', async () => {
        await submitClientEvidenceRequest(ctx.client, requestId, {});
        const { submittedAt } = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } });
        await transitionEvidenceRequest(ctx.auditor, requestId, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt!.toISOString() });
        const promoted = await prisma.evidence.findFirstOrThrow({ where: { tenantId: T, fileName: 'ledger.txt' } });
        expect(promoted.fileSize).toBe(FIVE_TB);
    });

    it('is recorded in the audit trail, and the chain verifies', async () => {
        const rows = await prisma.auditLog.findMany({
            where: { tenantId: T, action: 'EVIDENCE_FILE_UPLOADED' },
            orderBy: { createdAt: 'asc' },
            select: { detailsJson: true },
        });
        expect(rows.map((r) => (r.detailsJson as { after: { sizeBytes: number } }).after.sizeBytes)).toEqual([THREE_GB, FIVE_TB]);
        const chain = await verifyAuditChain(T, prisma);
        expect(chain).toMatchObject({ valid: true, unhashedEntries: 0 });
        expect(chain.totalEntries).toBeGreaterThan(5);
    });
});

describe('the columns keep a whole number of bytes', () => {
    it.each(['-1', '1.5', "'NaN'", "'Infinity'", '9007199254740992'])('refuses %s', async (value) => {
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "FileRecord" SET "sizeBytes" = ${value} WHERE "id" = $1`, uploaded.three.fileRecordId),
        ).rejects.toThrow(/FileRecord_sizeBytes_whole_bytes/);
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "Evidence" SET "fileSize" = ${value} WHERE "id" = $1`, uploaded.three.id),
        ).rejects.toThrow(/Evidence_fileSize_whole_bytes/);
    });
});
