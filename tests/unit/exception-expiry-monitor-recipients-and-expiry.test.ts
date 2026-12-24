/**
 * The control-exception expiry monitor over a fake client: which accepters
 * and approvers are emailed at a 30/14/7-day window (active members only,
 * the approver only when distinct), what happens with no recipient or a
 * duplicate, and how past-due exceptions flip to EXPIRED with an audit row.
 */
import { strictMock } from '../helpers/strict-mock';

const mockEnqueue = jest.fn();
const mockReopen = jest.fn();

jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), { appendAuditEntry: jest.fn() }),
);
jest.mock('@/app-layer/notifications/enqueue', () => ({
    enqueueEmail: (...a: unknown[]) => mockEnqueue(...a),
}));
jest.mock('@/app-layer/usecases/agent-harness-acceptance', () => ({
    reopenExpiredHarnessAcceptances: (...a: unknown[]) => mockReopen(...a),
}));

import type { PrismaClient } from '@prisma/client';
import { appendAuditEntry } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { runExceptionExpiryMonitor } from '@/app-layer/jobs/exception-expiry-monitor';

const NOW = new Date('2026-12-01T10:00:00Z');
const IN_7 = new Date('2026-12-08T09:00:00Z');
const IN_14 = new Date('2026-12-15T09:00:00Z');
const IN_10 = new Date('2026-12-11T09:00:00Z');

interface Person {
    email: string | null;
    name: string | null;
}
interface Candidate {
    id: string;
    tenantId: string;
    controlId: string;
    expiresAt: Date | null;
    riskAcceptedByUserId: string | null;
    approvedByUserId: string | null;
    control: { id: string; name: string | null; code: string | null } | null;
    tenant: { slug: string };
    riskAcceptedBy: Person | null;
    approvedBy: Person | null;
}

function candidate(id: string, over: Partial<Candidate> = {}): Candidate {
    return {
        id,
        tenantId: 't1',
        controlId: 'ctl-1',
        expiresAt: IN_7,
        riskAcceptedByUserId: 'u-maria',
        approvedByUserId: 'u-petar',
        control: { id: 'ctl-1', name: 'Access reviews', code: 'AC-2' },
        tenant: { slug: 'acme' },
        riskAcceptedBy: { email: 'maria@example.com', name: 'Maria' },
        approvedBy: { email: 'petar@example.com', name: 'Petar' },
        ...over,
    };
}

interface PastDue {
    id: string;
    tenantId: string;
    controlId: string;
    expiresAt: Date | null;
}

function fakeDb(opts: { candidates?: Candidate[]; pastDue?: PastDue[]; active?: string[]; updated?: number[] }) {
    const updates = [...(opts.updated ?? [])];
    const findExceptions = jest.fn(async (args: { where: { expiresAt: { gte?: Date } } }) =>
        args.where.expiresAt.gte ? (opts.candidates ?? []) : (opts.pastDue ?? []),
    );
    const updateMany = jest.fn(async () => ({ count: updates.length ? (updates.shift() as number) : 1 }));
    const findMembers = jest.fn(async () =>
        (opts.active ?? []).map((key) => {
            const [tenantId, userId] = key.split(':');
            return { tenantId, userId };
        }),
    );
    const db = {
        controlException: { findMany: findExceptions, updateMany },
        tenantMembership: { findMany: findMembers },
    } as unknown as PrismaClient;
    return { db, findExceptions, updateMany, findMembers };
}

beforeEach(() => {
    mockEnqueue.mockResolvedValue({ id: 'out-1', dedupeKey: 'k' });
    mockReopen.mockResolvedValue(0);
});

afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
});

const emails = () => mockEnqueue.mock.calls.map((c) => (c[1] as { toEmail: string }).toEmail);

describe('scope', () => {
    it('scans the whole system by default and reads no memberships with nobody to email', async () => {
        const { db, findExceptions, findMembers } = fakeDb({});
        const r = await runExceptionExpiryMonitor(db);
        expect(r).toEqual({
            scanned: 0,
            enqueued: 0,
            skippedDuplicate: 0,
            skippedNoEmail: 0,
            skippedNoRecipient: 0,
            transitionedToExpired: 0,
            harnessShortfallsReopened: 0,
        });
        for (const call of findExceptions.mock.calls) {
            expect((call[0] as { where: Record<string, unknown> }).where.tenantId).toBeUndefined();
        }
        expect(findMembers).not.toHaveBeenCalled();
    });

    it('scopes every read to one tenant and reports reopened harness shortfalls', async () => {
        mockReopen.mockResolvedValue(2);
        const { db, findExceptions } = fakeDb({});
        const r = await runExceptionExpiryMonitor(db, { tenantId: 't1', now: NOW });
        expect(r.harnessShortfallsReopened).toBe(2);
        expect(mockReopen).toHaveBeenCalledWith(db, NOW, 't1');
        for (const call of findExceptions.mock.calls) {
            expect((call[0] as unknown as { where: { tenantId: string } }).where.tenantId).toBe('t1');
        }
    });
});

describe('reminders', () => {
    it('emails the active accepter and a distinct active approver, falling back to the email for a missing name', async () => {
        const { db } = fakeDb({
            candidates: [
                candidate('ex-1', {
                    riskAcceptedBy: { email: 'maria@example.com', name: null },
                    approvedBy: { email: 'petar@example.com', name: null },
                    control: null,
                }),
            ],
            active: ['t1:u-maria', 't1:u-petar'],
        });
        const r = await runExceptionExpiryMonitor(db, { now: NOW });
        expect(r.enqueued).toBe(2);
        expect(mockEnqueue.mock.calls[0][1]).toEqual({
            tenantId: 't1',
            type: 'EXCEPTION_EXPIRING',
            toEmail: 'maria@example.com',
            entityId: 'ex-1:7d',
            payload: {
                recipientName: 'maria@example.com',
                controlName: '(unnamed control)',
                controlCode: null,
                daysRemaining: 7,
                expiresAtIso: IN_7.toISOString(),
                tenantSlug: 'acme',
                exceptionId: 'ex-1',
                controlId: 'ctl-1',
            },
        });
        expect((mockEnqueue.mock.calls[1][1] as { payload: { recipientName: string } }).payload.recipientName).toBe('petar@example.com');
    });

    it('keeps named recipients and the control name, and never emails the approver twice', async () => {
        const { db } = fakeDb({
            candidates: [
                candidate('same-user', { approvedByUserId: 'u-maria', expiresAt: IN_14 }),
                candidate('same-email', { approvedBy: { email: 'maria@example.com', name: 'Maria again' } }),
            ],
            active: ['t1:u-maria', 't1:u-petar'],
        });
        await runExceptionExpiryMonitor(db, { now: NOW });
        expect(emails()).toEqual(['maria@example.com', 'maria@example.com']);
        const first = mockEnqueue.mock.calls[0][1] as { entityId: string; payload: { recipientName: string; controlName: string; controlCode: string } };
        expect(first.entityId).toBe('same-user:14d');
        expect(first.payload).toMatchObject({ recipientName: 'Maria', controlName: 'Access reviews', controlCode: 'AC-2' });
    });

    it('emails only the approver when there is no accepter on record', async () => {
        const { db } = fakeDb({
            candidates: [candidate('ex-1', { riskAcceptedBy: null, riskAcceptedByUserId: null })],
            active: ['t1:u-petar'],
        });
        await runExceptionExpiryMonitor(db, { now: NOW });
        expect(emails()).toEqual(['petar@example.com']);
    });

    it('skips an exception whose people have left, outside a window, or with no date', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const { db } = fakeDb({
            candidates: [
                candidate('left'),
                candidate('no-window', { expiresAt: IN_10 }),
                candidate('no-date', { expiresAt: null }),
                candidate('no-people', { riskAcceptedBy: null, approvedBy: null, riskAcceptedByUserId: null, approvedByUserId: null }),
            ],
            active: ['t2:u-maria'],
        });
        const r = await runExceptionExpiryMonitor(db, { now: NOW });
        expect(r).toMatchObject({ scanned: 2, enqueued: 0, skippedNoRecipient: 2 });
        expect(warn).toHaveBeenCalledWith('exception-expiry-monitor: no recipient resolvable', {
            component: 'exception-expiry-monitor',
            exceptionId: 'left',
            tenantId: 't1',
        });
    });

    it('counts an email the outbox already holds as a duplicate', async () => {
        mockEnqueue.mockResolvedValueOnce(null);
        const { db } = fakeDb({ candidates: [candidate('ex-1')], active: ['t1:u-maria', 't1:u-petar'] });
        const r = await runExceptionExpiryMonitor(db, { now: NOW });
        expect(r).toMatchObject({ enqueued: 1, skippedDuplicate: 1 });
    });
});

describe('past-due exceptions', () => {
    it('flips each still-approved past-due exception to EXPIRED with a system audit row, skipping one changed meanwhile', async () => {
        const { db, updateMany } = fakeDb({
            pastDue: [
                { id: 'gone', tenantId: 't1', controlId: 'ctl-1', expiresAt: new Date('2026-11-30T00:00:00Z') },
                { id: 'x1', tenantId: 't1', controlId: 'ctl-2', expiresAt: new Date('2026-11-29T00:00:00Z') },
                { id: 'x2', tenantId: 't2', controlId: 'ctl-3', expiresAt: null },
            ],
            updated: [0, 1, 1],
        });
        const r = await runExceptionExpiryMonitor(db, { now: NOW });
        expect(r.transitionedToExpired).toBe(2);
        expect(updateMany).toHaveBeenCalledTimes(3);
        expect((updateMany.mock.calls[0] as unknown as [{ data: unknown }])[0].data).toEqual({ status: 'EXPIRED' });
        const audit = jest.mocked(appendAuditEntry);
        expect(audit).toHaveBeenCalledTimes(2);
        expect(audit.mock.calls[0][0]).toMatchObject({
            tenantId: 't1',
            userId: null,
            actorType: 'SYSTEM',
            entityId: 'x1',
            action: 'CONTROL_EXCEPTION_EXPIRED',
        });
        const after = (audit.mock.calls.map((c) => (c[0] as { detailsJson: { after: { expiresAtIso: string | null } } }).detailsJson.after.expiresAtIso));
        expect(after).toEqual(['2026-11-29T00:00:00.000Z', null]);
    });
});
