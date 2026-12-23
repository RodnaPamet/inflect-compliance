/**
 * The hourly evidence-request release scan over a fake client: how due
 * drafts are grouped per audit, scheduler and email choice, how a refused
 * group act is halved down to the drafts that cannot open, which refusals are recorded as
 * release failures and which are left for the next run, and who hears of a
 * failed release.
 */
const mockResolve = jest.fn();
const mockBuildSys = jest.fn();
const mockOpen = jest.fn();
const mockEmail = jest.fn();
const mockRecordFailure = jest.fn();
const mockNotify = jest.fn();
const mockReadBells = jest.fn();
const mockTx = { tag: 'tx' };

jest.mock('@/lib/db-context', () => ({
    ...jest.requireActual('@/lib/db-context'),
    runInTenantContext: (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(mockTx),
}));
jest.mock('@/app-layer/context-system', () => ({
    buildTenantSystemJobContext: (...a: unknown[]) => mockBuildSys(...a),
    resolveMemberContextWithReason: (...a: unknown[]) => mockResolve(...a),
}));
jest.mock('@/app-layer/usecases/audit-evidence-requests', () => ({
    openEvidenceRequests: (...a: unknown[]) => mockOpen(...a),
    emailOpenedRequests: (...a: unknown[]) => mockEmail(...a),
    recordReleaseFailureInTx: (...a: unknown[]) => mockRecordFailure(...a),
}));
jest.mock('@/app-layer/notifications/evidence-request', () => ({
    createEvidenceRequestNotifications: (...a: unknown[]) => mockNotify(...a),
}));
jest.mock('@/app-layer/notifications/evidence-request-bells', () => ({
    ...jest.requireActual('@/app-layer/notifications/evidence-request-bells'),
    readRequestBellChoices: (...a: unknown[]) => mockReadBells(...a),
}));

import type { PrismaClient } from '@prisma/client';
import { logger } from '@/lib/observability/logger';
import {
    EVIDENCE_REQUEST_RELEASE_SCAN_CAP,
    processEvidenceRequestReleases,
} from '@/app-layer/jobs/evidence-request-release';
import { makeRequestContext } from '../helpers/make-context';

const NOW = new Date('2026-12-21T09:00:00Z');
const RELEASE_ON = new Date('2026-12-21T00:00:00Z');

interface Draft {
    id: string;
    tenantId: string;
    auditId: string;
    number: number;
    title: string;
    releaseOn: Date | null;
    releaseNotifyByEmail: boolean | null;
    releaseScheduledByUserId: string | null;
    tenant: { slug: string };
    requesters: Array<{ userId: string }>;
}

function draft(id: string, over: Partial<Draft> = {}): Draft {
    return {
        id,
        tenantId: 't1',
        auditId: 'audit-1',
        number: 7,
        title: `Request ${id}`,
        releaseOn: RELEASE_ON,
        releaseNotifyByEmail: true,
        releaseScheduledByUserId: 'user-petar',
        tenant: { slug: 'acme' },
        requesters: [{ userId: 'user-maria' }],
        ...over,
    };
}

function refusal(reason: unknown): Error {
    return Object.assign(new Error('refused'), { details: { reason } });
}

function fakeDb(drafts: Draft[], active: string[] = []) {
    const findDrafts = jest.fn(async () => drafts);
    const findMembers = jest.fn(async () => active.map((userId) => ({ userId })));
    const db = {
        auditEvidenceRequest: { findMany: findDrafts },
        tenantMembership: { findMany: findMembers },
    } as unknown as PrismaClient;
    return { db, findDrafts, findMembers };
}

const memberCtx = makeRequestContext('EDITOR', { userId: 'user-petar', tenantId: 't1' });

beforeEach(() => {
    mockResolve.mockResolvedValue({ ok: true, ctx: memberCtx });
    mockBuildSys.mockResolvedValue(makeRequestContext('ADMIN', { tenantId: 't1' }));
    mockRecordFailure.mockResolvedValue(true);
    mockNotify.mockResolvedValue({ created: 1 });
    mockReadBells.mockResolvedValue(new Map());
    mockEmail.mockResolvedValue(undefined);
});

/** What `openEvidenceRequests` answers: each opened request by id. */
function openedAs(ids: string[]) {
    return { opened: ids.map((id) => ({ id })) };
}

afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

describe('the scan', () => {
    it('reads the whole system on a UTC day by default', async () => {
        const { db, findDrafts } = fakeDb([]);
        await expect(processEvidenceRequestReleases(db)).resolves.toEqual({ scanned: 0, released: 0, failed: 0, left: 0, byFailure: {} });
        const where = (findDrafts.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
        expect(where.tenantId).toBeUndefined();
        expect(where.status).toBe('DRAFT');
    });

    it("scopes to one tenant and counts the day in the given zone", async () => {
        const { db, findDrafts } = fakeDb([]);
        await processEvidenceRequestReleases(db, { tenantId: 't1', now: new Date('2026-12-21T23:30:00Z'), tz: 'Europe/Sofia' });
        const where = (findDrafts.mock.calls[0] as unknown as [{ where: { tenantId: string; releaseOn: { lte: Date } } }])[0].where;
        expect(where.tenantId).toBe('t1');
        expect(where.releaseOn.lte).toEqual(new Date('2026-12-22T00:00:00Z'));
    });

    it('caps the scan, warning that the rest wait, and skips drafts with no scheduler', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const many = Array.from({ length: EVIDENCE_REQUEST_RELEASE_SCAN_CAP + 1 }, (_, i) =>
            draft(`d${i}`, { releaseScheduledByUserId: null }),
        );
        const { db } = fakeDb(many);
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r.scanned).toBe(EVIDENCE_REQUEST_RELEASE_SCAN_CAP);
        expect(warn).toHaveBeenCalledWith('evidence-request-release scan capped; the rest wait for the next run', {
            component: 'evidence-request-release',
            cap: EVIDENCE_REQUEST_RELEASE_SCAN_CAP,
        });
        expect(mockResolve).not.toHaveBeenCalled();
    });

    it('opens drafts of one audit, scheduler and email choice in one act as the scheduler, then emails that group once', async () => {
        mockOpen.mockResolvedValueOnce(openedAs(['a', 'b'])).mockResolvedValueOnce(openedAs(['c']));
        const { db } = fakeDb([draft('a'), draft('b'), draft('c', { releaseNotifyByEmail: null })]);
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r).toEqual({ scanned: 3, released: 3, failed: 0, left: 0, byFailure: {} });
        expect(mockOpen).toHaveBeenNthCalledWith(1, memberCtx, { requestIds: ['a', 'b'], notifyByEmail: false }, { dueOn: '2026-12-21' });
        expect(mockOpen).toHaveBeenNthCalledWith(2, memberCtx, { requestIds: ['c'], notifyByEmail: false }, { dueOn: '2026-12-21' });
        expect(mockEmail).toHaveBeenCalledTimes(1);
        expect(mockEmail).toHaveBeenCalledWith(memberCtx, ['a', 'b']);
    });
});

describe('a scheduler who cannot act', () => {
    it('records SCHEDULER_NOT_A_MEMBER and SCHEDULER_NOT_ACTIVE per draft, and skips a draft with no date', async () => {
        mockResolve
            .mockResolvedValueOnce({ ok: false, reason: 'NOT_A_MEMBER' })
            .mockResolvedValueOnce({ ok: false, reason: 'NOT_ACTIVE', status: 'DEACTIVATED' });
        const { db } = fakeDb([
            draft('a'),
            draft('b', { releaseOn: null }),
            draft('c', { auditId: 'audit-2', releaseScheduledByUserId: 'user-elena' }),
        ]);
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r).toEqual({
            scanned: 3,
            released: 0,
            failed: 2,
            left: 0,
            byFailure: { SCHEDULER_NOT_A_MEMBER: 1, SCHEDULER_NOT_ACTIVE: 1 },
        });
        expect(mockRecordFailure).toHaveBeenCalledTimes(2);
        expect(mockRecordFailure.mock.calls[0][0]).toBe(mockTx);
        expect(mockRecordFailure.mock.calls[0][2]).toEqual({
            id: 'a',
            auditId: 'audit-1',
            number: 7,
            releaseOn: RELEASE_ON,
            scheduledByUserId: 'user-petar',
            failure: 'SCHEDULER_NOT_A_MEMBER',
        });
        expect(mockOpen).not.toHaveBeenCalled();
    });
});

describe('a refused opening', () => {
    it('halves a refused group down to single drafts: opens what it can, records failures, leaves changed drafts', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const refusedAs: Record<string, string> = {
            b: 'NO_REQUESTEE',
            c: 'RELEASE_CHANGED',
            d: 'WRONG_STATUS',
            e: 'EVIDENCE_REQUEST_CHANGED',
            f: 'REQUESTEE_NOT_ELIGIBLE',
        };
        mockOpen.mockImplementation(async (_ctx: unknown, input: { requestIds: string[] }) => {
            const unfit = input.requestIds.find((id) => refusedAs[id]);
            if (unfit) throw refusal(refusedAs[unfit]);
            return openedAs(input.requestIds);
        });
        const { db } = fakeDb(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => draft(id)));
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r).toEqual({
            scanned: 6,
            released: 1,
            failed: 2,
            left: 3,
            byFailure: { NO_REQUESTEE: 1, PEOPLE_NOT_ELIGIBLE: 1 },
        });
        const singles = mockOpen.mock.calls
            .map((c) => (c[1] as { requestIds: string[] }).requestIds)
            .filter((ids) => ids.length === 1)
            .map(([id]) => id);
        expect(singles.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
        expect(mockOpen.mock.calls[0][1]).toEqual({ requestIds: ['a', 'b', 'c', 'd', 'e', 'f'], notifyByEmail: false });
        expect(mockEmail).toHaveBeenCalledTimes(1);
        expect(mockEmail).toHaveBeenCalledWith(memberCtx, ['a']);
        expect(warn).not.toHaveBeenCalled();
    });

    it('leaves an unexplained refusal of a single draft for the next run, with a warning', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        mockOpen.mockRejectedValueOnce('a bare string');
        const { db } = fakeDb([draft('a')]);
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r).toEqual({ scanned: 1, released: 0, failed: 0, left: 1, byFailure: {} });
        expect(warn).toHaveBeenCalledWith('evidence-request-release: a draft was not released and is left for the next run', {
            component: 'evidence-request-release',
            tenantId: 't1',
            requestId: 'a',
            reason: 'UNEXPECTED',
        });
    });

    it('names an unknown reason, and treats a non-string reason or no reason as unexplained', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        mockOpen
            .mockRejectedValueOnce(refusal('DATABASE_DOWN'))
            .mockRejectedValueOnce(refusal(42))
            .mockRejectedValueOnce(Object.assign(new Error('x'), { details: { other: true } }))
            .mockRejectedValueOnce(null);
        const { db } = fakeDb([
            draft('a'),
            draft('b', { auditId: 'audit-2' }),
            draft('c', { auditId: 'audit-3' }),
            draft('d', { auditId: 'audit-4' }),
        ]);
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r.left).toBe(4);
        expect(warn.mock.calls.map((c) => (c[1] as { reason: string }).reason)).toEqual([
            'DATABASE_DOWN',
            'UNEXPECTED',
            'UNEXPECTED',
            'UNEXPECTED',
        ]);
    });

    it('leaves a draft somebody re-dated meanwhile, whose failure could not be recorded', async () => {
        mockOpen.mockRejectedValueOnce(refusal('AUDIT_READ_ONLY'));
        mockRecordFailure.mockResolvedValueOnce(false);
        const { db } = fakeDb([draft('a')]);
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r).toEqual({ scanned: 1, released: 0, failed: 0, left: 1, byFailure: {} });
        expect(mockNotify).not.toHaveBeenCalled();
    });
});

describe('who hears of a failed release', () => {
    it("rings the ACTIVE requesters and the scheduler, once each, keyed on the request's day", async () => {
        mockOpen.mockRejectedValueOnce(refusal('NOT_A_REQUESTER'));
        const { db, findMembers } = fakeDb(
            [draft('a', { requesters: [{ userId: 'user-maria' }, { userId: 'user-georgi' }, { userId: 'user-petar' }] })],
            ['user-maria', 'user-petar'],
        );
        const r = await processEvidenceRequestReleases(db, { now: NOW });
        expect(r.byFailure).toEqual({ SCHEDULER_MAY_NOT_OPEN: 1 });
        expect((findMembers.mock.calls[0] as unknown as [{ where: { userId: { in: string[] } } }])[0].where.userId.in).toEqual([
            'user-georgi',
            'user-maria',
            'user-petar',
        ]);
        expect(mockReadBells).toHaveBeenCalledWith(db, 't1', ['a']);
        const [, kind, target, recipients, keyOf] = mockNotify.mock.calls[0] as [
            unknown,
            string,
            Record<string, unknown>,
            string[],
            (u: string) => string,
        ];
        expect(kind).toBe('EVIDENCE_REQUEST_RELEASE_FAILED');
        expect(target).toEqual({ tenantId: 't1', tenantSlug: 'acme', requestId: 'a', number: 7, title: 'Request a' });
        expect([...recipients].sort()).toEqual(['user-maria', 'user-petar']);
        expect(keyOf('user-maria')).toBe('t1:EVIDENCE_REQUEST_RELEASE_FAILED:a:user-maria:2026-12-21');
        expect(mockBuildSys).toHaveBeenCalledWith({ tenantId: 't1', tenantSlug: 'acme', job: 'evidence-request-release' });
    });
});
