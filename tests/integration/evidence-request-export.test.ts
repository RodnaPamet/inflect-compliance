/**
 * Infleqt Audit 4Un (#6457) against a real database: the request list as an
 * Excel file (owner decisions 156-159).
 *
 *   - the firm's file holds exactly what the list shows: its filters, the
 *     search text, My/Team and "Show accepted", in the list's order, through
 *     the list's own narrowing functions;
 *   - the firm's details: tags, the note COUNT and never a note's text,
 *     restrictions, documents with their descriptions; a person without
 *     fieldwork gets no drafts and no note column;
 *   - a client's file is their own view: a contributor's only what is asked of
 *     them, a request kept to the people asked is not a manager's, and no note,
 *     tag, draft or control is ever in it;
 *   - nothing to export, or an unknown query, refuses; each export writes one
 *     audit row with counts only;
 *   - two tenants: another workspace's requests never reach the file.
 */
import JSZip from 'jszip';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createEvidenceRequest, openEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { uploadClientRequestFile } from '@/app-layer/usecases/client-evidence-requests';
import { addRequestNote } from '@/app-layer/usecases/evidence-request-notes';
import { addRequestTag } from '@/app-layer/usecases/evidence-request-tags';
import {
    exportClientEvidenceRequestsWorkbook,
    exportEvidenceRequestsWorkbook,
    type ClientRequestExportQuery,
    type RequestExportQuery,
} from '@/app-layer/usecases/evidence-request-export';
import { parseListExportQuery, listExportQuery, REQUEST_FILTER_KEYS } from '@/lib/audit-evidence-requests/list-filter';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'req-export-it-a';
const B = 'req-export-it-b';
const ORG = 'req-export-it-org';
const EMAIL = '@req-export-it.test';
const PEOPLE = ['auditor', 'auditor2', 'reader', 'asked', 'colleague', 'manager', 'bAuditor', 'bClient'];
const NOTE_TEXT = 'Partner said the March statement is missing';

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
const ids: Record<string, string> = {};

async function clear() {
    for (const t of [A, B]) {
        await prisma.auditEvidenceRequestNote.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestTag.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestClientItem.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestTemplate.deleteMany({ where: { tenantId: t } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: ClientLevel) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${key}` } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

/** Each row of a sheet as its cells' text, in order. */
function rowsOf(sheetXml: string): string[][] {
    return [...sheetXml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)].map((m) =>
        [...m[1].matchAll(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
            const inner = c[1] ?? '';
            const text = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
            return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
        }),
    );
}

interface Book {
    requests: Array<Record<string, string>>;
    documents: Array<Record<string, string>>;
    headers: string[];
    raw: string;
}

async function read(bytes: Uint8Array): Promise<Book> {
    const zip = await JSZip.loadAsync(bytes);
    const sheet = async (n: number) => (await zip.file(`xl/worksheets/sheet${n}.xml`)?.async('string')) ?? '';
    const [s1, s2] = [await sheet(1), await sheet(2)];
    const asRecords = (rows: string[][]) => rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i] ?? ''])));
    return { requests: asRecords(rowsOf(s1)), documents: asRecords(rowsOf(s2)), headers: rowsOf(s1)[0] ?? [], raw: s1 + s2 };
}

const team = (over: Partial<RequestExportQuery> = {}): RequestExportQuery => ({
    state: {},
    search: '',
    view: 'TEAM',
    showFinished: false,
    ...over,
});
const clientTeam = (over: Partial<ClientRequestExportQuery> = {}): ClientRequestExportQuery => ({
    state: {},
    search: '',
    view: 'TEAM',
    showFinished: false,
    ...over,
});

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as Error).name;
    }
    return 'RESOLVED';
}

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
    const { resetStorageProvider } = await import('@/lib/storage');
    resetStorageProvider();
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await member('auditor', A, Role.ADMIN);
    await member('auditor2', A, Role.AUDITOR);
    await member('reader', A, Role.READER);
    await member('asked', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('bAuditor', B, Role.ADMIN);
    await member('bClient', B, Role.CLIENT, 'CONTRIBUTOR');
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    const bAudit = (await prisma.audit.create({ data: { tenantId: B, title: 'Other client audit', status: 'IN_PROGRESS' } })).id;

    const bank = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title: 'Bank statements',
        description: 'All accounts, March',
        requesteeIds: [people.asked],
        requesterIds: [people.auditor2],
    });
    const leavers = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title: 'Leaver list',
        requesteeIds: [people.colleague],
        requesterIds: [people.auditor],
        restrictions: { visibility: true },
    });
    const draft = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title: 'Draft only',
        requesteeIds: [people.asked],
        requesterIds: [people.auditor],
    });
    await openEvidenceRequests(ctx.auditor, { requestIds: [bank.id, leavers.id], notifyByEmail: false });
    await addRequestTag(ctx.auditor, bank.id, 'Cash');
    await addRequestNote(ctx.auditor, bank.id, NOTE_TEXT);
    await uploadClientRequestFile(ctx.asked, bank.id, new File(['x'], 'march.pdf', { type: 'text/plain' }), {
        description: 'The March statement',
    });
    const other = await createEvidenceRequest(ctx.bAuditor, {
        auditId: bAudit,
        title: 'Another workspace',
        requesteeIds: [people.bClient],
        requesterIds: [people.bAuditor],
    });
    Object.assign(ids, { bank: bank.id, leavers: leavers.id, draft: draft.id, other: other.id });
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe("the firm's file (decisions 156, 157, 159)", () => {
    it('holds every request the team list shows, drafts included for fieldwork, in the list order', async () => {
        const book = await read((await exportEvidenceRequestsWorkbook(ctx.auditor, team(), 'en')).bytes);
        expect(book.requests.map((r) => r.Title)).toEqual(['Bank statements', 'Leaver list', 'Draft only']);
        expect(book.raw).not.toContain('Another workspace');
    });

    it('narrows by the same filters, search and My view the list applies', async () => {
        const searched = await read(
            (await exportEvidenceRequestsWorkbook(ctx.auditor, team({ search: 'leaver' }), 'en')).bytes,
        );
        expect(searched.requests.map((r) => r.Title)).toEqual(['Leaver list']);
        const drafts = await read(
            (await exportEvidenceRequestsWorkbook(ctx.auditor, team({ state: { status: ['DRAFT'] } }), 'en')).bytes,
        );
        expect(drafts.requests.map((r) => r.Title)).toEqual(['Draft only']);
        const mine = await read((await exportEvidenceRequestsWorkbook(ctx.auditor2, team({ view: 'MINE' }), 'en')).bytes);
        expect(mine.requests.map((r) => r.Title)).toEqual(['Bank statements']);
        const tagged = await read(
            (await exportEvidenceRequestsWorkbook(ctx.auditor, team({ state: { tag: ['cash'] } }), 'en')).bytes,
        );
        expect(tagged.requests.map((r) => r.Title)).toEqual(['Bank statements']);
    });

    it('carries the details: people, tags, a note count and never the note text, restrictions, documents', async () => {
        const book = await read((await exportEvidenceRequestsWorkbook(ctx.auditor, team(), 'en')).bytes);
        const bank = book.requests.find((r) => r.Title === 'Bank statements')!;
        expect(bank).toMatchObject({
            Audit: 'FY2026 audit',
            Status: 'Open',
            Description: 'All accounts, March',
            // The creator is always a requester, and the first one added is primary (4Ui).
            'Primary owner': 'Person auditor',
            'Asked by': 'Person auditor; Person auditor2',
            'Asked of': 'Person asked',
            Tags: 'Cash',
            Notes: '1',
            'Client documents': '1',
            'Only the people asked see it': 'No',
        });
        expect(book.requests.find((r) => r.Title === 'Leaver list')!['Only the people asked see it']).toBe('Yes');
        expect(book.raw).not.toContain(NOTE_TEXT);
        expect(book.documents).toEqual([
            expect.objectContaining({
                'Request title': 'Bank statements',
                Kind: 'Client file',
                Name: 'march.pdf',
                'Added by': 'Person asked',
                Description: 'The March statement',
                'Accepted into the evidence register': 'No',
            }),
        ]);
    });

    it('is worded in Bulgarian for a Bulgarian exporter', async () => {
        const book = await read((await exportEvidenceRequestsWorkbook(ctx.auditor, team(), 'bg')).bytes);
        expect(book.headers).toEqual(expect.arrayContaining(['Одит', 'Заглавие', 'Статус', 'Поискана от', 'Отправена към', 'Бележки']));
        expect(book.requests.find((r) => r['Заглавие'] === 'Bank statements')!['Статус']).toBe('Изпратена');
    });

    it('gives someone without fieldwork no drafts and no note column', async () => {
        const book = await read((await exportEvidenceRequestsWorkbook(ctx.reader, team(), 'en')).bytes);
        expect(book.requests.map((r) => r.Title)).not.toContain('Draft only');
        expect(book.headers).not.toContain('Notes');
    });

    it('refuses when nothing is left after the filters, and writes one counted audit row per export', async () => {
        await expect(
            reasonOf(exportEvidenceRequestsWorkbook(ctx.auditor, team({ search: 'no such request' }), 'en')),
        ).resolves.toBe('NOTHING_TO_EXPORT');
        const before = await prisma.auditLog.count({ where: { tenantId: A, action: 'EVIDENCE_REQUESTS_EXPORTED' } });
        await exportEvidenceRequestsWorkbook(ctx.auditor, team({ search: 'bank' }), 'en');
        const rows = await prisma.auditLog.findMany({
            where: { tenantId: A, action: 'EVIDENCE_REQUESTS_EXPORTED' },
            select: { detailsJson: true, details: true },
            orderBy: { createdAt: 'desc' },
        });
        expect(rows).toHaveLength(before + 1);
        expect(rows[0].detailsJson).toMatchObject({ category: 'data_lifecycle', operation: 'exported', recordCount: 1 });
        expect(JSON.stringify(rows[0])).not.toContain('bank');
    });

    it('another workspace exports only its own', async () => {
        const book = await read((await exportEvidenceRequestsWorkbook(ctx.bAuditor, team(), 'en')).bytes);
        expect(book.requests.map((r) => r.Title)).toEqual(['Another workspace']);
    });
});

describe("a client's file (decision 158)", () => {
    it("a contributor's holds only what is asked of them, with no firm-only data", async () => {
        const book = await read((await exportClientEvidenceRequestsWorkbook(ctx.asked, clientTeam(), 'en')).bytes);
        expect(book.requests.map((r) => r.Title)).toEqual(['Bank statements']);
        expect(book.headers).not.toEqual(expect.arrayContaining(['Tags']));
        expect(book.headers).not.toContain('Notes');
        expect(book.headers).not.toContain('Control');
        expect(book.raw).not.toContain(NOTE_TEXT);
        expect(book.raw).not.toContain('Cash');
        expect(book.raw).not.toContain('Draft only');
        expect(book.requests[0]).toMatchObject({
            'Asked of me': 'Yes',
            'Primary owner': 'Person auditor',
            'Asked by': 'Person auditor; Person auditor2',
        });
        expect(book.documents).toEqual([expect.objectContaining({ Name: 'march.pdf', Description: 'The March statement' })]);
    });

    it('a manager does not get a request kept to the people asked', async () => {
        const book = await read((await exportClientEvidenceRequestsWorkbook(ctx.manager, clientTeam(), 'en')).bytes);
        expect(book.requests.map((r) => r.Title)).toEqual(['Bank statements']);
        await expect(
            reasonOf(exportClientEvidenceRequestsWorkbook(ctx.manager, clientTeam({ view: 'MINE' }), 'en')),
        ).resolves.toBe('NOTHING_TO_EXPORT');
    });

    it('a firm person is refused the client export', async () => {
        await expect(exportClientEvidenceRequestsWorkbook(ctx.auditor, clientTeam(), 'en')).rejects.toMatchObject({
            status: 404,
        });
    });
});

describe('the export query', () => {
    it('round-trips the list state and refuses what the list never sends', () => {
        const state = { audit: [auditId], status: ['OPEN', 'RETURNED'], tag: ['cash'] };
        const query = listExportQuery(REQUEST_FILTER_KEYS, { state, search: 'bank', view: 'MINE', showFinished: true });
        expect(parseListExportQuery(REQUEST_FILTER_KEYS, new URLSearchParams(query))).toEqual({
            state,
            search: 'bank',
            view: 'MINE',
            showFinished: true,
        });
        expect(() => parseListExportQuery(REQUEST_FILTER_KEYS, new URLSearchParams('tenantId=x'))).toThrow();
        expect(() => parseListExportQuery(REQUEST_FILTER_KEYS, new URLSearchParams('view=ALL'))).toThrow();
    });
});
