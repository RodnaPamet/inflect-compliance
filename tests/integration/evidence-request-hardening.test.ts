/**
 * Infleqt Audit 4UH (#6460) against a real database: what the hardening of the
 * request screens fixed in the auditors' usecase.
 *
 *   - cancelling a draft tells nobody, and a cancelled draft stays the
 *     auditors' own: no reader finds it on the list, the page or the export;
 *   - an edit made from a request that changed since is refused, so nobody's
 *     restriction, colleague or wording is put back by an older form;
 *   - past the read cap the newest audit is what the list keeps, every audit
 *     is still named, and a chosen audit or status is read in full, by the
 *     list and by the Excel export;
 *   - a request still waiting in an audit that is over is due to nobody: the
 *     calendar drops it, and keeps what was answered;
 *   - an import and a copy of 500 requests, the most either takes, finish: they
 *     write their rows together instead of outliving the transaction;
 *   - copying forward keeps the prior primary owner when five are kept, and
 *     names a firm field whose value the firm has retired.
 */
import { randomUUID } from 'crypto';

import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    EVIDENCE_REQUEST_READ_CAP,
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    getEvidenceRequest,
    importEvidenceRequests,
    listEvidenceRequests,
    openEvidenceRequests,
    setEvidenceRequestRelease,
    setEvidenceRequestRestrictions,
    transitionEvidenceRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { exportEvidenceRequestsWorkbook } from '@/app-layer/usecases/evidence-request-export';
import { loadEvidenceRequestEvents } from '@/app-layer/usecases/compliance-calendar/loaders-core';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const T = 'request-hardening-it';
/** A workspace holding more requests than one read returns. */
const BIG = 'request-hardening-big-it';
const ORG = 'request-hardening-org-it';
const EMAIL = '@request-hardening-it.test';
const PEOPLE = ['auditor', 'second', 'third', 'fourth', 'fifth', 'sixth', 'reader', 'client', 'colleague'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let audit = '';
let nextAudit = '';
let oldBig = '';
let newBig = '';

async function clear() {
    for (const t of [T, BIG]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [T, BIG]);
    await prisma.tenant.deleteMany({ where: { id: { in: [T, BIG] } } });
    await prisma.auditFirmRequestFieldValue.deleteMany({ where: { organizationId: ORG } });
    await prisma.auditFirmRequestField.deleteMany({ where: { organizationId: ORG } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${key}` } });
    people[key] = user.id;
    const isClient = role === Role.CLIENT;
    await prisma.tenantMembership.create({
        data: { tenantId: T, userId: user.id, role, ...(isClient ? { clientLevel: 'MANAGER' as const } : {}) },
    });
    ctx[key] = makeRequestContext(role, {
        tenantId: T,
        tenantSlug: T,
        userId: user.id,
        ...(isClient ? { client: { level: 'MANAGER' as const } } : {}),
    });
}

async function draft(title: string, over: Partial<Parameters<typeof createEvidenceRequest>[1]> = {}) {
    return createEvidenceRequest(ctx.auditor, {
        auditId: audit,
        title,
        requesteeIds: [people.client],
        requesterIds: [people.second],
        ...over,
    });
}

async function opened(title: string) {
    const r = await draft(title);
    await openEvidenceRequests(ctx.auditor, { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

const bellsOf = (userId: string) => prisma.notification.count({ where: { tenantId: T, userId } });

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as { status?: number }).status ?? String(err);
    }
    return 'RESOLVED';
}

/** Requests written straight to the table: what is tested is the read, not their creation. */
async function seed(auditId: string, count: number, statusOf: (i: number) => 'OPEN' | 'ACCEPTED') {
    await prisma.auditEvidenceRequest.createMany({
        data: Array.from({ length: count }, (_, i) => ({
            id: randomUUID(),
            tenantId: BIG,
            auditId,
            number: i + 1,
            title: `Request ${i + 1}`,
            status: statusOf(i),
            createdByUserId: people.auditor,
            openedAt: new Date('2026-01-05T09:00:00Z'),
            openedByUserId: people.auditor,
            ...(statusOf(i) === 'ACCEPTED'
                ? {
                      submittedAt: new Date('2026-01-06T09:00:00Z'),
                      submittedByUserId: people.client,
                      decidedAt: new Date('2026-01-07T09:00:00Z'),
                      decidedByUserId: people.auditor,
                  }
                : {}),
        })),
    });
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    for (const t of [T, BIG]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: ORG } });
    for (const key of ['auditor', 'second', 'third', 'fourth', 'fifth', 'sixth']) await member(key, Role.AUDITOR);
    await member('reader', Role.READER);
    await member('client', Role.CLIENT);
    await member('colleague', Role.CLIENT);
    audit = (await prisma.audit.create({ data: { tenantId: T, title: 'FY2025', status: 'IN_PROGRESS' } })).id;
    nextAudit = (await prisma.audit.create({ data: { tenantId: T, title: 'FY2026', status: 'PLANNED' } })).id;

    await prisma.tenantMembership.create({ data: { tenantId: BIG, userId: people.auditor, role: Role.AUDITOR } });
    ctx.big = makeRequestContext('AUDITOR', { tenantId: BIG, tenantSlug: BIG, userId: people.auditor });
    oldBig = (
        await prisma.audit.create({ data: { tenantId: BIG, title: 'FY2024', status: 'COMPLETED', createdAt: new Date('2025-01-01T00:00:00Z') } })
    ).id;
    newBig = (
        await prisma.audit.create({ data: { tenantId: BIG, title: 'FY2026', status: 'IN_PROGRESS', createdAt: new Date('2026-01-01T00:00:00Z') } })
    ).id;
    await seed(oldBig, EVIDENCE_REQUEST_READ_CAP, (i) => (i < 3 ? 'OPEN' : 'ACCEPTED'));
    await seed(newBig, 20, () => 'OPEN');
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a request nobody was ever asked', () => {
    it('cancelling a draft tells nobody; cancelling an open one tells the client', async () => {
        const quiet = await draft('Suspected payroll fraud');
        const before = { client: await bellsOf(people.client), second: await bellsOf(people.second) };
        await transitionEvidenceRequest(ctx.auditor, quiet.id, { transition: 'CANCEL' });
        expect({ client: await bellsOf(people.client), second: await bellsOf(people.second) }).toEqual(before);

        const told = await opened('Bank letters');
        const afterOpening = await bellsOf(people.client);
        await transitionEvidenceRequest(ctx.auditor, told, { transition: 'CANCEL' });
        expect(await bellsOf(people.client)).toBe(afterOpening + 1);
    });

    it('a cancelled draft is hidden from whom the draft was; a cancelled open request is not', async () => {
        const never = await draft('Working note: weak controls');
        await transitionEvidenceRequest(ctx.auditor, never.id, { transition: 'CANCEL' });
        const sent = await opened('Loan agreements');
        await transitionEvidenceRequest(ctx.auditor, sent, { transition: 'CANCEL' });

        const readerSees = (await listEvidenceRequests(ctx.reader, {})).requests.map((r) => r.id);
        expect(readerSees).toContain(sent);
        expect(readerSees).not.toContain(never.id);
        expect(await reasonOf(getEvidenceRequest(ctx.reader, never.id))).toBe(404);
        expect((await listEvidenceRequests(ctx.auditor, {})).requests.map((r) => r.id)).toContain(never.id);
        expect((await getEvidenceRequest(ctx.reader, sent)).status).toBe('CANCELLED');
    });
});

describe('an edit made from an older request', () => {
    it('is refused, and puts nothing back', async () => {
        const id = await opened('Stock count sheets');
        const loaded = await getEvidenceRequest(ctx.auditor, id);

        // Meanwhile somebody restricts it, renames it and asks a second client user.
        await setEvidenceRequestRestrictions(ctx.second, id, { visibility: true });
        await updateEvidenceRequest(ctx.second, id, { title: 'Stock count sheets, all sites', requesteeIds: [people.client, people.colleague] });

        const stale = updateEvidenceRequest(ctx.auditor, id, {
            title: 'Stock count sheets',
            requesteeIds: [people.client],
            restrictions: { visibility: false },
            expectedUpdatedAt: loaded.updatedAt,
        });
        expect(await reasonOf(stale)).toBe('EVIDENCE_REQUEST_CHANGED');
        const now = await getEvidenceRequest(ctx.auditor, id);
        expect(now.title).toBe('Stock count sheets, all sites');
        expect(now.requestees.map((p) => p.id).sort()).toEqual([people.client, people.colleague].sort());
        expect(now.clientRestrictions?.set.visibility).toBe(true);

        // From the request as it is now, the same person's edit is taken.
        await updateEvidenceRequest(ctx.auditor, id, { dueDate: '2027-03-31', expectedUpdatedAt: now.updatedAt });
        expect((await getEvidenceRequest(ctx.auditor, id)).dueDate).toContain('2027-03-31');
    });

    it('starts from an act’s answer, which shows the restrictions in force', async () => {
        // The page keeps what an act answers as the request; without them each switch would read as off.
        const id = (await draft('Payroll register')).id;
        await setEvidenceRequestRestrictions(ctx.auditor, id, { visibility: true });
        const scheduled = await setEvidenceRequestRelease(ctx.auditor, { requestIds: [id], release: { on: '2027-06-01', notifyByEmail: false } });
        expect(scheduled.requests[0].clientRestrictions?.set.visibility).toBe(true);
        const { opened: [answer] } = await openEvidenceRequests(ctx.auditor, { requestIds: [id], notifyByEmail: false });
        expect(answer).toEqual(await getEvidenceRequest(ctx.auditor, id));
    });

    it('an edit of the people alone moves what a form is judged by', async () => {
        const id = await opened('Fixed asset register');
        const loaded = await getEvidenceRequest(ctx.auditor, id);
        await updateEvidenceRequest(ctx.second, id, { requesteeIds: [people.client, people.colleague] });
        expect((await getEvidenceRequest(ctx.auditor, id)).updatedAt).not.toBe(loaded.updatedAt);
        expect(
            await reasonOf(updateEvidenceRequest(ctx.auditor, id, { requesteeIds: [people.client], expectedUpdatedAt: loaded.updatedAt })),
        ).toBe('EVIDENCE_REQUEST_CHANGED');
    });
});

describe('past the read cap', () => {
    it('the list keeps the newest audit, names every audit, and reads a chosen one in full', async () => {
        const first = await listEvidenceRequests(ctx.big, {});
        expect(first.truncated).toBe(true);
        expect(first.requests).toHaveLength(EVIDENCE_REQUEST_READ_CAP);
        expect(first.requests.filter((r) => r.auditId === newBig)).toHaveLength(20);
        expect(first.audits?.map((a) => a.id)).toEqual([newBig, oldBig]);

        const chosen = await listEvidenceRequests(ctx.big, { auditIds: [oldBig] });
        expect(chosen.truncated).toBe(false);
        expect(chosen.requests).toHaveLength(EVIDENCE_REQUEST_READ_CAP);
        expect(chosen.audits).toBeUndefined();

        const outstanding = await listEvidenceRequests(ctx.big, { statuses: ['OPEN', 'NOT_A_STATUS'] });
        expect(outstanding.truncated).toBe(false);
        expect(outstanding.requests).toHaveLength(23);
    });

    it('the Excel export takes a narrowed list and refuses only one that is itself too long', async () => {
        const query = (audits: string[], showFinished: boolean) => ({
            state: audits.length > 0 ? { audit: audits } : {},
            search: '',
            view: 'TEAM' as const,
            showFinished,
        });
        const file = await exportEvidenceRequestsWorkbook(ctx.big, query([newBig], true), 'en');
        expect(file.bytes.length).toBeGreaterThan(0);
        // With the finished ones hidden, the list on screen is 23 rows long.
        await expect(exportEvidenceRequestsWorkbook(ctx.big, query([], false), 'en')).resolves.toBeDefined();
        expect(await reasonOf(exportEvidenceRequestsWorkbook(ctx.big, query([], true), 'en'))).toBe('EXPORT_TOO_LARGE');
    });
});

describe('the calendar, once an audit is over', () => {
    it.each(['COMPLETED', 'CANCELLED'] as const)('an audit %s: what still waits leaves it, what was answered stays', async (over) => {
        const dueDate = '2027-02-10';
        const audited = (await prisma.audit.create({ data: { tenantId: T, title: `Over: ${over}`, status: 'IN_PROGRESS' } })).id;
        const make = async (title: string) =>
            (await createEvidenceRequest(ctx.auditor, { auditId: audited, title, dueDate, requesteeIds: [people.client], open: true })).id;
        const waiting = await make('Never answered');
        const answered = await make('Answered');
        await prisma.auditEvidenceRequest.update({
            where: { id: answered },
            data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: people.client },
        });
        const onCalendar = async () => {
            const res = await runInTenantContext(ctx.auditor, (db) =>
                loadEvidenceRequestEvents(
                    db,
                    ctx.auditor,
                    { from: new Date('2027-02-01T00:00:00Z'), to: new Date('2027-02-28T00:00:00Z') },
                    new Date('2027-03-01T00:00:00Z'),
                    500,
                ),
            );
            return res.events.map((e) => e.entityId).filter((id) => id === waiting || id === answered).sort();
        };
        expect(await onCalendar()).toEqual([waiting, answered].sort());
        await prisma.audit.update({ where: { id: audited }, data: { status: over } });
        expect(await onCalendar()).toEqual([answered]);
    });
});

describe('500 requests in one act', () => {
    it('are imported, then copied forward, each with its number, people, primary and audit row', async () => {
        const from = (await prisma.audit.create({ data: { tenantId: T, title: 'Large', status: 'IN_PROGRESS' } })).id;
        const to = (await prisma.audit.create({ data: { tenantId: T, title: 'Large, next year', status: 'PLANNED' } })).id;
        const imported = await importEvidenceRequests(ctx.auditor, {
            auditId: from,
            mode: 'DRAFT',
            notifyByEmail: false,
            rows: Array.from({ length: 500 }, (_, i) => ({
                title: `Ledger ${i + 1}`,
                description: 'Please send the ledger.',
                requesterEmails: [`second${EMAIL}`],
                requesteeEmails: [`client${EMAIL}`, `colleague${EMAIL}`],
            })),
        });
        expect(imported).toMatchObject({ created: 500, skipped: [], errors: [] });
        const copied = await copyEvidenceRequestsForward(ctx.second, { fromAuditId: from, toAuditId: to, requestIds: imported.createdIds });
        expect(copied.created).toBe(500);

        const rows = await prisma.auditEvidenceRequest.findMany({
            where: { tenantId: T, auditId: to },
            select: {
                id: true,
                number: true,
                title: true,
                requesters: { select: { userId: true, isPrimary: true } },
                requestees: { select: { userId: true, isPrimary: true } },
            },
            orderBy: { number: 'asc' },
        });
        expect(rows.map((r) => r.number)).toEqual(Array.from({ length: 500 }, (_, i) => i + 1));
        expect(rows.map((r) => r.id)).toEqual(copied.createdIds);
        for (const r of rows) {
            expect(r.title).toBe(`Ledger ${r.number}`);
            // The importer was each request's primary owner, and stays it on the copy.
            expect(r.requesters.filter((p) => p.isPrimary).map((p) => p.userId)).toEqual([people.auditor]);
            expect(r.requestees.filter((p) => p.isPrimary).map((p) => p.userId)).toEqual([people.client]);
            expect(r.requestees).toHaveLength(2);
        }
        for (const ids of [imported.createdIds, copied.createdIds]) {
            expect(
                await prisma.auditLog.count({ where: { tenantId: T, action: 'EVIDENCE_REQUEST_CREATED', entityId: { in: ids } } }),
            ).toBe(500);
        }
        // The next request carries on from the last number.
        expect((await createEvidenceRequest(ctx.auditor, { auditId: to, title: 'One more' })).number).toBe(501);
    }, 60_000);
});

describe('copying forward', () => {
    it('keeps the prior primary owner when only five fit, and names a retired field value', async () => {
        const field = await prisma.auditFirmRequestField.create({ data: { organizationId: ORG, slot: 1, fieldName: 'Phase' } });
        const value = await prisma.auditFirmRequestFieldValue.create({
            data: { organizationId: ORG, fieldId: field.id, valueLabel: 'Q1 fieldwork', labelKey: 'q1 fieldwork' },
        });
        // Five requesters, the last one added the primary; the sixth copies it.
        const prior = await draft('Trial balance', {
            requesterIds: [people.second, people.third, people.fourth, people.fifth],
            primaryRequesterId: people.fifth,
            firmFields: { '1': value.id },
        });
        await prisma.auditFirmRequestFieldValue.update({ where: { id: value.id }, data: { retiredAt: new Date() } });

        const result = await copyEvidenceRequestsForward(ctx.sixth, { fromAuditId: audit, toAuditId: nextAudit, requestIds: [prior.id] });
        const copy = await getEvidenceRequest(ctx.sixth, result.createdIds[0]);
        expect(copy.requesters.find((p) => p.primary)?.id).toBe(people.fifth);
        expect(copy.requesters).toHaveLength(5);
        expect(result.adjusted).toEqual([expect.objectContaining({ firmFieldsDropped: ['Phase'], controlDropped: false })]);
    });
});
