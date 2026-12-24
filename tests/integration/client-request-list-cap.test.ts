/**
 * A client's request list past its read cap, against a real database (4UH).
 *
 * The list and the Excel export read at most `CLIENT_REQUEST_READ_CAP` rows.
 * They used to filter what was read, so past the cap a filter could not bring
 * a request back and a short filtered list refused to export:
 *
 *   - what a cut read loses is the oldest audit, never this year's, and the
 *     reply names every audit the person sees, so the filter offers them all;
 *   - the audits and statuses the list names narrow the read before the cap;
 *   - the export is refused for the list asked for, not for the workspace;
 *   - narrowing only takes away: another person's request, a draft and another
 *     workspace's audit stay out, whatever is named.
 */
import JSZip from 'jszip';
import { PrismaClient, Role } from '@prisma/client';
import { NextRequest } from 'next/server';

const getClientCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getClientCtx: (...args: unknown[]) => getClientCtxMock(...args),
}));

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { GET } from '@/app/api/t/[tenantSlug]/client/requests/route';
import {
    CLIENT_REQUEST_READ_CAP,
    listClientEvidenceRequests,
    type ClientRequestListPage,
} from '@/app-layer/usecases/client-evidence-requests';
import { exportClientEvidenceRequestsWorkbook, type ClientRequestExportQuery } from '@/app-layer/usecases/evidence-request-export';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-list-cap-it-a';
const B = 'client-list-cap-it-b';
const EMAIL = '@client-list-cap-it.test';
const PEOPLE = ['auditor', 'manager', 'contributor', 'outsider'];
/** The ids sort against the audits' age, so an order by id alone would keep the wrong one. */
const THIS_YEAR = 'client-list-cap-it-1-this-year';
const LONG_AGO = 'client-list-cap-it-9-long-ago';
const PLANNED = 'client-list-cap-it-3-planned';
const KEPT = 'client-list-cap-it-4-kept';

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};

async function clear() {
    for (const t of [A, B]) {
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: ClientLevel) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

/** `count` requests of an audit, numbered on from `from`. */
async function requests(
    auditId: string,
    from: number,
    count: number,
    status: 'DRAFT' | 'OPEN' | 'ACCEPTED',
    over: { restrictClientVisibility?: boolean } = {},
) {
    const at = new Date();
    const opened = { openedAt: at, openedByUserId: people.auditor };
    const decided = { submittedAt: at, submittedByUserId: people.contributor, decidedAt: at, decidedByUserId: people.auditor };
    await prisma.auditEvidenceRequest.createMany({
        data: Array.from({ length: count }, (_, i) => ({
            tenantId: A,
            auditId,
            number: from + i,
            title: `Request ${from + i}`,
            status,
            createdByUserId: people.auditor,
            ...(status === 'DRAFT' ? {} : opened),
            ...(status === 'ACCEPTED' ? decided : {}),
            ...over,
        })),
    });
}

/** The list as the page asks for it, through the route. */
async function get(who: string, query: string): Promise<{ status: number; body: ClientRequestListPage }> {
    getClientCtxMock.mockResolvedValue(ctx[who]);
    const res = await GET(new NextRequest(`http://localhost/api/t/${A}/client/requests?${query}`), {
        params: Promise.resolve({ tenantSlug: A }),
    });
    return { status: res.status, body: (await res.json()) as ClientRequestListPage };
}

const exported = (over: Partial<ClientRequestExportQuery>): ClientRequestExportQuery => ({
    state: {},
    search: '',
    view: 'TEAM',
    showFinished: false,
    ...over,
});

async function rowsExported(query: ClientRequestExportQuery): Promise<number> {
    const { bytes, requestCount } = await exportClientEvidenceRequestsWorkbook(ctx.manager, query, 'en');
    const zip = await JSZip.loadAsync(bytes);
    const xml = (await zip.file('xl/worksheets/sheet1.xml')?.async('string')) ?? '';
    // Less the header row; the file holds what it says it holds.
    expect((xml.match(/<row /g) ?? []).length - 1).toBe(requestCount);
    return requestCount;
}

beforeAll(async () => {
    await clear();
    for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await member('auditor', A, Role.AUDITOR);
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('contributor', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('outsider', B, Role.CLIENT, 'MANAGER');
    const audit = (id: string, title: string, createdAt: string) =>
        prisma.audit.create({ data: { id, tenantId: A, title, status: 'IN_PROGRESS', createdAt: new Date(createdAt) } });
    await audit(LONG_AGO, 'FY2023 audit', '2023-02-01');
    await audit(KEPT, 'Board matters', '2024-02-01');
    await audit(THIS_YEAR, 'FY2026 audit', '2026-02-01');
    await audit(PLANNED, 'FY2027 audit', '2026-11-01');
    // One audit alone fills the read; the oldest has 20 of its own.
    await requests(THIS_YEAR, 1, CLIENT_REQUEST_READ_CAP - 5, 'ACCEPTED');
    await requests(THIS_YEAR, CLIENT_REQUEST_READ_CAP - 4, 10, 'OPEN');
    await requests(LONG_AGO, 1, 15, 'OPEN');
    await requests(LONG_AGO, 16, 5, 'ACCEPTED');
    await requests(PLANNED, 1, 1, 'DRAFT');
    await requests(KEPT, 1, 1, 'OPEN', { restrictClientVisibility: true });
    const asked = await prisma.auditEvidenceRequest.findFirstOrThrow({ where: { tenantId: A, auditId: LONG_AGO, number: 1 } });
    await prisma.auditEvidenceRequestRequestee.create({ data: { tenantId: A, requestId: asked.id, userId: people.contributor } });
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a list past its read cap', () => {
    it('keeps the newest audit, says it was cut, and names every audit the person sees', async () => {
        const { body } = await get('manager', '');
        expect(body.requests).toHaveLength(CLIENT_REQUEST_READ_CAP);
        expect(body.truncated).toBe(true);
        expect(new Set(body.requests.map((r) => r.auditId))).toEqual(new Set([THIS_YEAR]));
        expect(body.requests.slice(0, 3).map((r) => r.number)).toEqual([1, 2, 3]);
        // Not the audit with only a draft, nor the one kept to the people asked.
        expect(body.audits).toEqual([
            { id: THIS_YEAR, title: 'FY2026 audit' },
            { id: LONG_AGO, title: 'FY2023 audit' },
        ]);
    });

    it('brings an old audit back whole once it is chosen', async () => {
        const { body } = await get('manager', `auditIds=${LONG_AGO}`);
        expect(body.requests).toHaveLength(20);
        expect(body.requests.every((r) => r.auditId === LONG_AGO)).toBe(true);
        expect(body).toMatchObject({ truncated: false });
        expect(body.audits).toBeUndefined();
    });

    it('narrows by status before the cap, so accepted requests do not use it up', async () => {
        const { body } = await get('manager', 'statuses=DRAFT,OPEN,SUBMITTED,RETURNED,CANCELLED');
        expect(body.truncated).toBe(false);
        expect(body.requests.map((r) => r.status)).toEqual(Array(25).fill('OPEN'));
        expect(new Set(body.requests.map((r) => r.auditId))).toEqual(new Set([THIS_YEAR, LONG_AGO]));
        const both = await get('manager', `auditIds=${LONG_AGO},${THIS_YEAR}&statuses=ACCEPTED,RETURNED`);
        expect(both.body.requests).toHaveLength(CLIENT_REQUEST_READ_CAP);
    });

    it('refuses a status there is not', async () => {
        expect((await get('manager', 'statuses=OPEN,LOST')).status).toBe(400);
    });

    it('only takes away: naming an audit or a status shows nobody more than they see', async () => {
        expect((await get('manager', `auditIds=${PLANNED},${KEPT}`)).body.requests).toEqual([]);
        expect((await get('manager', 'statuses=DRAFT')).body.requests).toEqual([]);
        expect((await get('contributor', `auditIds=${THIS_YEAR}`)).body.requests).toEqual([]);
        expect((await get('contributor', `auditIds=${LONG_AGO}`)).body.requests.map((r) => r.number)).toEqual([1]);
        expect(await listClientEvidenceRequests(ctx.outsider, { auditIds: [LONG_AGO, THIS_YEAR] })).toEqual({
            requests: [],
            truncated: false,
        });
    });
});

describe('the export is judged on the list asked for', () => {
    it('exports a short list from a workspace that holds more than the cap', async () => {
        expect(await rowsExported(exported({ state: { audit: [LONG_AGO] }, showFinished: true }))).toBe(20);
        // The list as it opens: accepted requests are out of it.
        expect(await rowsExported(exported({}))).toBe(25);
        expect(await rowsExported(exported({ state: { status: ['OPEN'], audit: [THIS_YEAR] } }))).toBe(10);
    });

    it('still refuses a list that is too long, and one with nothing in it', async () => {
        await expect(exportClientEvidenceRequestsWorkbook(ctx.manager, exported({ showFinished: true }), 'en')).rejects.toMatchObject({
            details: { reason: 'EXPORT_TOO_LARGE' },
        });
        // A status the list never offers is an empty list, not an error of the database's.
        await expect(
            exportClientEvidenceRequestsWorkbook(ctx.manager, exported({ state: { status: ['LOST'] } }), 'en'),
        ).rejects.toMatchObject({ details: { reason: 'NOTHING_TO_EXPORT' } });
    });
});
