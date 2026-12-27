/**
 * Infleqt Audit 5H, against a real database and the local disk provider: a
 * file a person uploads keeps its name and its type, and an accepted file is in
 * the register at once.
 *
 *   - a Bulgarian name too long for one file on disk uploads, on every path;
 *   - a ZIP a Windows browser reports as `application/x-zip-compressed` is taken
 *     and stored as `application/zip`, on every path;
 *   - each download answers with the name's own letters: a client's file and a
 *     template on both sides, evidence, and an External auditor's evidence,
 *     streamed or through a signed link;
 *   - an acceptance refreshes the cached register and queues the file for the
 *     knowledge index, after it commits.
 */
jest.mock('ioredis', () => require('ioredis-mock'));
process.env.REDIS_URL = 'redis://localhost:6379';

const mockCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getTenantCtx: () => mockCtx(),
    getClientCtx: () => mockCtx(),
    getExternalAuditCtx: () => mockCtx(),
}));
const mockIndexFiles = jest.fn();
jest.mock('@/app-layer/jobs/knowledge-index-enqueue', () => ({
    ...jest.requireActual('@/app-layer/jobs/knowledge-index-enqueue'),
    enqueueKnowledgeIndexForFiles: (...args: unknown[]) => mockIndexFiles(...args),
}));

import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { disconnectRedis, getRedis } from '@/lib/redis';
import { getStorageProvider, resetStorageProvider } from '@/lib/storage';
import { EMPTY_EXTERNAL_AUDIT_AUTHORITY } from '@/lib/external-audit/authority';
import {
    createEvidenceRequest,
    getEvidenceRequest,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { submitClientEvidenceRequest, uploadClientRequestFile } from '@/app-layer/usecases/client-evidence-requests';
import { addRequestTemplate } from '@/app-layer/usecases/evidence-request-templates';
import { listEvidence, replaceEvidenceFile, uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { GET as clientItem } from '@/app/api/t/[tenantSlug]/client/requests/[requestId]/items/[itemId]/download/route';
import { GET as clientTemplate } from '@/app/api/t/[tenantSlug]/client/requests/[requestId]/templates/[templateId]/download/route';
import { GET as auditorItem } from '@/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/client-items/[itemId]/download/route';
import { GET as auditorTemplate } from '@/app/api/t/[tenantSlug]/audits/evidence-requests/[requestId]/templates/[templateId]/download/route';
import { GET as evidenceDownload } from '@/app/api/t/[tenantSlug]/evidence/files/[fileId]/download/route';
import { GET as externalDownload } from '@/app/api/t/[tenantSlug]/external-audit/files/[fileId]/download/route';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const S = randomUUID().slice(0, 8);
const T = `file-names-${S}`;
const ORG = `file-names-org-${S}`;
const LONG_NAME = `${'Д'.repeat(90)}.pdf`;
const NAME = 'Договор за наем.pdf';
const LETTERS = `filename*=UTF-8''${encodeURIComponent(NAME)}`;

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
const saved = { provider: process.env.STORAGE_PROVIDER, bucket: process.env.S3_BUCKET, id: process.env.S3_ACCESS_KEY_ID, secret: process.env.S3_SECRET_ACCESS_KEY };

async function member(key: string, role: Role, clientLevel?: 'CONTRIBUTOR') {
    const email = `${key}.${S}@file-names.test`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = user.id;
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: user.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId: T,
        tenantSlug: T,
        userId: user.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

/** Bytes of its own, so no upload reuses another's record. */
const file = (name: string, type = 'application/pdf') => new File([`${name} ${randomUUID()}`], name, { type });
const request = async () =>
    (await createEvidenceRequest(ctx.lead, { auditId, title: 'Rent', requesteeIds: [people.client], open: true })).id;
const clearScans = () => prisma.fileRecord.updateMany({ where: { tenantId: T }, data: { scanStatus: 'CLEAN', scannedAt: new Date() } });

/** Every way a person hands a file over, each answering the stored record's id. */
const UPLOADS: Array<[string, (f: File) => Promise<string>]> = [
    ['a client file on a request', async (f) => {
        const item = await uploadClientRequestFile(ctx.client, await request(), f, {});
        return (await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: item.id } })).fileRecordId!;
    }],
    ['a template on a request', async (f) => {
        const template = await addRequestTemplate(ctx.lead, await request(), f);
        return (await prisma.auditEvidenceRequestTemplate.findUniqueOrThrow({ where: { id: template.id } })).fileRecordId!;
    }],
    ['evidence', async (f) => (await uploadEvidenceFile(ctx.lead, f, {})).fileRecord.id],
    ['a replaced evidence file', async (f) => {
        const first = await uploadEvidenceFile(ctx.lead, file('first.pdf'), {});
        return (await replaceEvidenceFile(ctx.lead, first.id, f)).fileRecord.id;
    }],
];

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
    resetStorageProvider();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: T, name: T, slug: T, organizationId: ORG } });
    await member('lead', Role.ADMIN);
    await member('client', Role.CLIENT, 'CONTRIBUTOR');
    auditId = (await prisma.audit.create({ data: { tenantId: T, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

beforeEach(() => mockIndexFiles.mockReset());

afterAll(async () => {
    for (const [key, value] of [['STORAGE_PROVIDER', saved.provider], ['S3_BUCKET', saved.bucket], ['S3_ACCESS_KEY_ID', saved.id], ['S3_SECRET_ACCESS_KEY', saved.secret]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    const inTenant = { where: { tenantId: T } };
    await getStorageProvider().deletePrefix(`tenants/${T}/`);
    await prisma.notificationOutbox.deleteMany(inTenant);
    await prisma.notification.deleteMany(inTenant);
    await prisma.auditEvidenceRequestTemplate.deleteMany(inTenant);
    await prisma.auditEvidenceRequestClientItem.deleteMany(inTenant);
    await prisma.auditEvidenceRequest.deleteMany(inTenant);
    await prisma.auditEvidenceRequestSequence.deleteMany(inTenant);
    await prisma.evidenceReview.deleteMany(inTenant);
    await prisma.evidence.deleteMany(inTenant);
    await prisma.fileRecord.deleteMany(inTenant);
    await prisma.audit.deleteMany(inTenant);
    await prisma.tenantMembership.deleteMany(inTenant);
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(people) } } });
    await disconnectRedis();
    await prisma.$disconnect();
});

describe('what a person uploads is kept as they named it', () => {
    it.each(UPLOADS)('%s takes a Bulgarian name of ninety letters', async (_what, upload) => {
        const record = await prisma.fileRecord.findUniqueOrThrow({ where: { id: await upload(file(LONG_NAME)) } });
        expect(record).toMatchObject({ status: 'STORED', originalName: LONG_NAME });
        expect(record.pathKey.endsWith('Д.pdf')).toBe(true);
    });

    it.each(UPLOADS)('%s takes a ZIP as Windows names it', async (_what, upload) => {
        const id = await upload(file('evidence.zip', 'application/x-zip-compressed'));
        const record = await prisma.fileRecord.findUniqueOrThrow({ where: { id } });
        expect(record).toMatchObject({ status: 'STORED', mimeType: 'application/zip' });
    });
});

describe('a download keeps the letters of the name', () => {
    const ids = { requestId: '', itemId: '', templateId: '', fileId: '' };
    const DOWNLOADS: Array<[string, () => RequestContext, (req: NextRequest, args: never) => Promise<Response>]> = [
        ['a client file, by the client', () => ctx.client, clientItem],
        ['a template, by the client', () => ctx.client, clientTemplate],
        ['a client file, by the auditor', () => ctx.lead, auditorItem],
        ['a template, by the auditor', () => ctx.lead, auditorTemplate],
        ['evidence', () => ctx.lead, evidenceDownload],
        ['evidence, by an External auditor', () => ctx.external, externalDownload],
    ];
    const answer = (get: (typeof DOWNLOADS)[number][2]) =>
        get(new NextRequest('http://localhost/api/t/x/download'), { params: Promise.resolve({ tenantSlug: T, ...ids }) } as never);

    beforeAll(async () => {
        ids.requestId = await request();
        ids.itemId = (await uploadClientRequestFile(ctx.client, ids.requestId, file(NAME), {})).id;
        ids.templateId = (await addRequestTemplate(ctx.lead, ids.requestId, file(NAME))).id;
        ids.fileId = (await uploadEvidenceFile(ctx.lead, file(NAME), {})).fileRecord.id;
        await clearScans();
        ctx.external = makeRequestContext('EXTERNAL_AUDITOR', {
            tenantId: T,
            tenantSlug: T,
            userId: people.lead,
            externalAudit: {
                grantId: 'grant',
                expiresAt: new Date(Date.now() + 86_400_000),
                areas: { ...EMPTY_EXTERNAL_AUDIT_AUTHORITY.areas, EVIDENCE: { view: true, download: true } },
                scope: { mode: 'WORKSPACE' },
            },
        });
    });

    it.each(DOWNLOADS)('%s', async (_what, who, get) => {
        mockCtx.mockResolvedValue(who());
        const res = await answer(get);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toContain(LETTERS);
        await res.body?.cancel();
    });

    it.each(DOWNLOADS)('%s, through a signed link', async (_what, who, get) => {
        // Signing is arithmetic over the key: nothing is asked of a bucket.
        Object.assign(process.env, { S3_BUCKET: 'names', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' });
        await prisma.fileRecord.updateMany({ where: { tenantId: T, originalName: NAME }, data: { storageProvider: 's3' } });
        mockCtx.mockResolvedValue(who());
        const res = await answer(get);
        expect(res.status).toBe(302);
        expect(new URL(res.headers.get('location')!).searchParams.get('response-content-disposition')).toContain(LETTERS);
    });
});

describe('an acceptance is seen at once', () => {
    it('refreshes the cached register and queues the file for the index, once committed', async () => {
        await getRedis()!.flushall();
        const id = await request();
        const title = `Rent ledger ${S}`;
        const item = await uploadClientRequestFile(ctx.client, id, file(NAME), { title });
        const { fileRecordId } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: item.id } });
        await submitClientEvidenceRequest(ctx.client, id, {});
        const titles = async () => (await listEvidence(ctx.lead)).map((e) => e.title);
        expect(await titles()).not.toContain(title);
        mockIndexFiles.mockReset();

        // Read from another connection: the row is there when the file is queued.
        const held: number[] = [];
        mockIndexFiles.mockImplementation(async () => {
            held.push(await prisma.evidence.count({ where: { tenantId: T, fileRecordId } }));
            return { enqueued: 1 };
        });
        const { submittedAt } = await getEvidenceRequest(ctx.lead, id);
        await transitionEvidenceRequest(ctx.lead, id, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt! });

        expect(await titles()).toContain(title);
        expect(mockIndexFiles.mock.calls.map((c) => [c[0].tenantId, c[1], c[2]])).toEqual([[T, [fileRecordId], 'parser-window']]);
        expect(held).toEqual([1]);
    });
});
