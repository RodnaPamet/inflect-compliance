/**
 * #6038 9c — importing evidence requests from parsed CSV rows and exporting
 * them, against a real database (owner decisions 2026-12-01): draft or open,
 * one email per person for an opening import, duplicate titles skipped, each
 * refused row reported with its reason and never stopping the others, and an
 * export that names people rather than addressing them.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    EVIDENCE_REQUEST_EXPORT_COLUMNS,
    exportEvidenceRequests,
    importEvidenceRequests,
    listEvidenceRequests,
} from '@/app-layer/usecases/audit-evidence-requests';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'evreq-csv-a';
const B = 'evreq-csv-b';
const EMAIL = '@evreq-csv.test';
const PEOPLE = ['auditor', 'auditor2', 'client', 'client2', 'reader', 'outsider'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.control.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    // By hash: the address is encrypted, so no match on it finds anybody.
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function person(key: string, tenantId: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    people[key] = user.id;
    ctx[key] = makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: user.id });
}

beforeAll(async () => {
    await clear();
    for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await person('auditor', A, Role.AUDITOR);
    await person('auditor2', A, Role.AUDITOR);
    await person('client', A, Role.EDITOR);
    await person('client2', A, Role.EDITOR);
    await person('reader', A, Role.READER);
    await person('outsider', B, Role.EDITOR);
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'Q1 audit', status: 'IN_PROGRESS' } })).id;
    await prisma.control.create({ data: { tenantId: A, name: 'Leaver access', code: 'AC-7' } });
    await prisma.control.create({ data: { tenantId: A, name: 'Twin one', code: 'DUP-1' } });
    await prisma.control.create({ data: { tenantId: A, name: 'Twin two', code: 'DUP-1' } });
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const mails = () => prisma.notificationOutbox.findMany({ where: { tenantId: A, type: 'EVIDENCE_REQUESTS_OPENED' } });

describe('importing evidence requests', () => {
    it('creates the good rows, skips duplicates, reports each refused row, and emails each person once', async () => {
        const result = await importEvidenceRequests(ctx.auditor, {
            auditId,
            mode: 'OPEN',
            notifyByEmail: true,
            rows: [
                { title: 'Leaver list', controlCode: 'AC-7', dueDate: '2026-12-20', requesteeEmails: [`client${EMAIL}`, `CLIENT2${EMAIL}`] },
                { title: 'Joiner list', requesteeEmails: [`client${EMAIL}`], requesterEmails: [`auditor2${EMAIL}`] },
                { title: 'leaver LIST', requesteeEmails: [`client${EMAIL}`] },
                { title: '', requesteeEmails: [`client${EMAIL}`] },
                { title: 'Nobody', requesteeEmails: [] },
                { title: 'Stranger', requesteeEmails: [`outsider${EMAIL}`] },
                { title: 'Reader asked', requesteeEmails: [`reader${EMAIL}`] },
                { title: 'Twin control', controlCode: 'DUP-1', requesteeEmails: [`client${EMAIL}`] },
                { title: 'No such control', controlCode: 'ZZ-9', requesteeEmails: [`client${EMAIL}`] },
                { title: 'Bad date', dueDate: '20/12/2026', requesteeEmails: [`client${EMAIL}`] },
            ],
        });
        expect(result.created).toBe(2);
        expect(result.skipped).toEqual([{ row: 3, title: 'leaver LIST', reason: 'DUPLICATE_TITLE' }]);
        expect(result.errors.map((e) => [e.row, e.reason])).toEqual([
            [4, 'TITLE_REQUIRED'],
            [5, 'NO_REQUESTEE'],
            [6, 'UNKNOWN_PERSON'],
            [7, 'REQUESTEE_NOT_ELIGIBLE'],
            [8, 'CONTROL_AMBIGUOUS'],
            [9, 'CONTROL_NOT_FOUND'],
            [10, 'DUE_DATE_INVALID'],
        ]);

        const { requests } = await listEvidenceRequests(ctx.auditor, { auditId });
        expect(requests.map((r) => [r.label, r.title, r.status])).toEqual([
            ['R-1', 'Leaver list', 'OPEN'],
            ['R-2', 'Joiner list', 'OPEN'],
        ]);
        expect(requests[0].control?.code).toBe('AC-7');
        expect(requests[1].requesters.map((p) => p.id).sort()).toEqual([people.auditor, people.auditor2].sort());

        // One email per person for the whole import: client gets both, client2 one.
        const sent = await mails();
        expect(sent).toHaveLength(2);
        expect(sent.map((m) => (m.bodyText.match(/R-\d/g) ?? []).length).sort()).toEqual([1, 2]);
    }, 60_000);

    it('a re-import skips the titles already there; a draft import emails nobody', async () => {
        const before = (await mails()).length;
        const again = await importEvidenceRequests(ctx.auditor, {
            auditId,
            mode: 'DRAFT',
            notifyByEmail: true,
            rows: [{ title: 'Leaver list' }, { title: 'Joiner list' }, { title: 'Firewall rules' }],
        });
        expect(again.created).toBe(1);
        expect(again.skipped.map((s) => s.title)).toEqual(['Leaver list', 'Joiner list']);
        expect((await mails()).length).toBe(before);
        const drafts = (await listEvidenceRequests(ctx.auditor, { auditId, status: 'DRAFT' })).requests;
        expect(drafts.map((r) => r.title)).toEqual(['Firewall rules']);
    }, 60_000);

    it('only someone doing fieldwork imports, and another tenant’s audit is not found', async () => {
        await expect(
            importEvidenceRequests(ctx.reader, { auditId, mode: 'DRAFT', notifyByEmail: false, rows: [{ title: 'x' }] }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
            importEvidenceRequests(ctx.outsider, { auditId, mode: 'DRAFT', notifyByEmail: false, rows: [{ title: 'x' }] }),
        ).rejects.toMatchObject({ status: 404 });
    }, 60_000);
});

describe('exporting evidence requests', () => {
    it('lists them with fixed columns, names people rather than addressing them, and hides drafts from readers', async () => {
        const full = await exportEvidenceRequests(ctx.auditor, auditId);
        expect(full.rows[0]).toEqual([...EVIDENCE_REQUEST_EXPORT_COLUMNS]);
        const byTitle = new Map(full.rows.slice(1).map((r) => [r[1], r]));
        expect([...byTitle.keys()].sort()).toEqual(['Firewall rules', 'Joiner list', 'Leaver list']);
        const leaver = byTitle.get('Leaver list')!;
        expect(leaver[0]).toBe('R-1');
        expect(leaver[4]).toBe('2026-12-20');
        expect(leaver[5]).toBe('AC-7');
        expect(leaver[8]).toBe('client; client2');
        expect(full.rows.flat().some((cell) => cell.includes(EMAIL))).toBe(false);

        const forReader = await exportEvidenceRequests(ctx.reader, auditId);
        expect(forReader.rows.slice(1).map((r) => r[1]).sort()).toEqual(['Joiner list', 'Leaver list']);

        expect((await exportEvidenceRequests(ctx.outsider, auditId)).rows).toHaveLength(1);
    }, 60_000);
});
