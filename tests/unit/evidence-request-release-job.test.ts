/**
 * Infleqt Audit 4Uj, 4UH: how the release job carries on. The real opening,
 * its people rules and its email are proved against a database in
 * `tests/integration/evidence-request-release.test.ts`; here the usecases are
 * stood in for, so an error can be put exactly where it would hurt:
 *
 *   - a failure that cannot be recorded, a bell that cannot be rung and a
 *     scheduler who cannot be read each cost their own drafts and nobody
 *     else's, and are counted and logged;
 *   - a large group goes out in batches, each emailed straight after it opens,
 *     so a run stopped part-way has emailed what it opened.
 */
jest.mock('@/lib/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/lib/db-context', () => ({ runInTenantContext: (_ctx: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
jest.mock('@/app-layer/context-system', () => ({
    buildTenantSystemJobContext: jest.fn(),
    resolveMemberContextWithReason: jest.fn(),
}));
jest.mock('@/app-layer/usecases/audit-evidence-requests', () => ({
    emailOpenedRequests: jest.fn(),
    openEvidenceRequests: jest.fn(),
    recordReleaseFailureInTx: jest.fn(),
}));
jest.mock('@/app-layer/notifications/evidence-request', () => ({ createEvidenceRequestNotifications: jest.fn() }));
jest.mock('@/app-layer/notifications/evidence-request-bells', () => ({
    applyRequestBells: (people: string[]) => people,
    choicesOf: () => ({ on: new Set(), off: new Set() }),
    readRequestBellChoices: jest.fn(),
}));

import type { PrismaClient } from '@prisma/client';

import { EVIDENCE_REQUEST_RELEASE_BATCH, processEvidenceRequestReleases } from '@/app-layer/jobs/evidence-request-release';
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import { createEvidenceRequestNotifications } from '@/app-layer/notifications/evidence-request';
import { emailOpenedRequests, openEvidenceRequests, recordReleaseFailureInTx } from '@/app-layer/usecases/audit-evidence-requests';
import { releaseFailureOf } from '@/lib/audit-evidence-requests/release';
import { badRequest } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { makeRequestContext } from '../helpers/make-context';

const resolveScheduler = jest.mocked(resolveMemberContextWithReason);
const open = jest.mocked(openEvidenceRequests);
const email = jest.mocked(emailOpenedRequests);
const record = jest.mocked(recordReleaseFailureInTx);
const ring = jest.mocked(createEvidenceRequestNotifications);
const warn = jest.mocked(logger.warn);
const logError = jest.mocked(logger.error);

const draft = (id: string, scheduler: string, notifyByEmail = false) => ({
    id,
    tenantId: 't1',
    auditId: 'audit-1',
    number: 1,
    title: id,
    releaseOn: new Date('2026-07-02T00:00:00.000Z'),
    releaseNotifyByEmail: notifyByEmail,
    releaseScheduledByUserId: scheduler,
    tenant: { slug: 'firm' },
    requesters: [{ userId: 'owner' }],
});

/** Run the job over `drafts`; every person is an ACTIVE member. */
const run = (drafts: ReturnType<typeof draft>[]) =>
    processEvidenceRequestReleases(
        {
            auditEvidenceRequest: { findMany: async () => drafts },
            tenantMembership: {
                findMany: async ({ where }: { where: { userId: { in: string[] } } }) =>
                    where.userId.in.map((userId) => ({ userId })),
            },
        } as unknown as PrismaClient,
        { now: new Date('2026-07-02T09:00:00.000Z') },
    );

const openedBy = () => open.mock.calls.map(([, input]) => input.requestIds);

beforeEach(() => {
    jest.resetAllMocks();
    resolveScheduler.mockImplementation(async ({ userId }) =>
        userId === 'gone' ? { ok: false, reason: 'NOT_A_MEMBER' } : { ok: true, ctx: makeRequestContext('AUDITOR', { userId, tenantId: 't1' }) },
    );
    open.mockImplementation(async (_ctx, input) => ({ opened: input.requestIds.map((id) => ({ id })) }) as never);
    record.mockResolvedValue(true);
});

describe('one draft’s error stops nobody else’s release', () => {
    it('a failure that cannot be recorded is left for the next run, and the rest go on', async () => {
        record.mockRejectedValueOnce(new Error('database is down'));
        const result = await run([draft('a', 'gone'), draft('b', 'gone'), draft('c', 'lead')]);
        expect(result).toMatchObject({ failed: 1, left: 1, released: 1, byFailure: { SCHEDULER_NOT_A_MEMBER: 1 } });
        expect(openedBy()).toEqual([['c']]);
        // Nothing was committed for `a`, so nobody is told it failed.
        expect(ring.mock.calls.map(([, , target]) => target.requestId)).toEqual(['b']);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('could not be recorded'),
            expect.objectContaining({ requestId: 'a', error: 'database is down' }),
        );
    });

    it('a bell that cannot be rung is logged: the failure stands, and the rest go on', async () => {
        ring.mockRejectedValueOnce(new Error('bell is down'));
        const result = await run([draft('a', 'gone'), draft('b', 'gone'), draft('c', 'lead')]);
        expect(result).toMatchObject({ failed: 2, left: 0, released: 1 });
        expect(ring.mock.calls.map(([, , target]) => target.requestId)).toEqual(['a', 'b']);
        expect(openedBy()).toEqual([['c']]);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('was not rung'),
            expect.objectContaining({ requestId: 'a', error: 'bell is down' }),
        );
    });

    it('a scheduler who cannot be read costs only their own drafts', async () => {
        resolveScheduler.mockRejectedValueOnce(new Error('timeout'));
        const result = await run([draft('a', 'senior'), draft('b', 'senior'), draft('c', 'lead')]);
        expect(result).toMatchObject({ failed: 0, left: 2, released: 1 });
        expect(openedBy()).toEqual([['c']]);
    });
});

describe('one email a batch, however many openings it took', () => {
    const many = Array.from({ length: 501 }, (_, i) => draft(`r${i}`, 'lead', true));

    it('a group larger than one batch is emailed batch by batch, each before the next opens', async () => {
        const order: string[] = [];
        open.mockImplementation(async (_ctx, input) => {
            order.push(`open ${input.requestIds.length}`);
            return { opened: input.requestIds.map((id) => ({ id })) } as never;
        });
        email.mockImplementation(async (_ctx, ids) => void order.push(`email ${ids.length}`));
        const result = await run(many);
        expect(result).toMatchObject({ released: 501, left: 0 });
        expect(openedBy().flat()).toEqual(many.map((d) => d.id));
        expect(Math.max(...openedBy().map((ids) => ids.length))).toBe(EVIDENCE_REQUEST_RELEASE_BATCH);
        expect(open.mock.calls.every(([, input]) => input.notifyByEmail === false)).toBe(true);
        expect(order).toEqual([...Array.from({ length: 5 }, () => ['open 100', 'email 100']).flat(), 'open 1', 'email 1']);
        expect(email.mock.calls.flatMap(([, ids]) => ids)).toEqual(many.map((d) => d.id));
    });

    it('an email that cannot be queued is logged, and the later batches still go out', async () => {
        email.mockRejectedValueOnce(new Error('outbox is down'));
        const result = await run(many.slice(0, 150));
        expect(result).toMatchObject({ released: 150, left: 0 });
        expect(email.mock.calls.map(([, ids]) => ids.length)).toEqual([100, 50]);
        expect(logError).toHaveBeenCalledWith(expect.stringContaining('not queued'), expect.objectContaining({ count: 100 }));
    });

    it('one unfit draft among a hundred is found in a few openings, not a hundred', async () => {
        open.mockImplementation(async (_ctx, input) => {
            if (input.requestIds.includes('r41')) throw badRequest('Nobody asked.', { reason: 'NO_REQUESTEE' });
            return { opened: input.requestIds.map((id) => ({ id })) } as never;
        });
        const result = await run(many.slice(0, 100));
        expect(result).toMatchObject({ released: 99, failed: 1 });
        expect(open.mock.calls.length).toBeLessThan(20);
        expect(email).toHaveBeenCalledTimes(1);
        expect(email.mock.calls[0][1]).toHaveLength(99);
    });

    it('a draft that cannot open is left out of it', async () => {
        open.mockImplementation(async (_ctx, input) => {
            if (input.requestIds.includes('r1')) throw badRequest('Nobody asked.', { reason: 'NO_REQUESTEE' });
            return { opened: input.requestIds.map((id) => ({ id })) } as never;
        });
        const result = await run(many.slice(0, 3));
        expect(result).toMatchObject({ released: 2, failed: 1, byFailure: { NO_REQUESTEE: 1 } });
        expect(openedBy()).toEqual([['r0', 'r1', 'r2'], ['r0', 'r1'], ['r0'], ['r1'], ['r2']]);
        expect(email).toHaveBeenCalledTimes(1);
        expect(email.mock.calls[0][1]).toEqual(['r0', 'r2']);
    });

    it('drafts scheduled without email send none', async () => {
        await run([draft('a', 'lead')]);
        expect(email).not.toHaveBeenCalled();
    });
});

describe('what a refused opening means', () => {
    it.each([
        ['NOT_A_REQUESTER', 'SCHEDULER_MAY_NOT_OPEN'],
        ['NO_AUDIT_VIEW', 'SCHEDULER_MAY_NOT_OPEN'],
        ['REQUESTEE_NOT_ELIGIBLE', 'PEOPLE_NOT_ELIGIBLE'],
        ['RELEASE_CHANGED', null],
        [undefined, null],
    ])('%s is %s', (reason, failure) => {
        expect(releaseFailureOf(reason)).toBe(failure);
    });
});
