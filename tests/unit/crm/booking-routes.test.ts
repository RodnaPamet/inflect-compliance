/**
 * CRM's booking routes (Inflect Business P08.3b): each seller and admin route
 * asks its key before the usecase, takes the hold's and the links' command id
 * from the body or the `Idempotency-Key` header, answers 201 for something
 * new and 200 for a replay, and refuses a body naming a status, a hold
 * expiry, a host's busy time or a workspace. The customer's link takes no
 * session, only a new start and only as a reschedule, and is never cached.
 * The usecases themselves are proved against the database in
 * `tests/integration/crm-bookings.test.ts`.
 */
import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: Array<{ fn: string; args: unknown[] }> = [];
const record = (fn: string, result: (args: unknown[]) => unknown) =>
    jest.fn(async (...args: unknown[]) => {
        calls.push({ fn, args });
        return result(args);
    });
let replayed = false;
jest.mock('@/app-layer/usecases/crm/booking-schedules', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/booking-schedules'),
    listCrmBookingSchedules: record('listSchedules', () => ({ items: [] })),
    getCrmBookingSchedule: record('getSchedule', () => ({ id: 'sch-1' })),
    listCrmBookingSlots: record('slots', () => ({ state: 'OPEN', slots: [] })),
    createCrmBookingSchedule: record('createSchedule', () => ({ id: 'sch-1' })),
    updateCrmBookingSchedule: record('updateSchedule', () => ({ id: 'sch-1' })),
}));
jest.mock('@/app-layer/usecases/crm/bookings', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/bookings'),
    listCrmBookings: record('list', () => ({ items: [], truncated: false })),
    getCrmBooking: record('get', () => ({ id: 'bk-1' })),
    holdCrmBooking: record('hold', () => ({ booking: { id: 'bk-1' }, confirmLink: null, replayed })),
    cancelCrmBooking: record('cancel', () => ({ booking: { id: 'bk-1' }, replayed: false })),
    recordCrmBookingOutcome: record('outcome', () => ({ booking: { id: 'bk-1' }, replayed: false })),
    issueCrmBookingLinks: record('links', () => ({ booking: { id: 'bk-1' }, links: [], replayed })),
}));
jest.mock('@/app-layer/usecases/crm/booking-public', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/booking-public'),
    readCrmBookingLink: record('readLink', () => ({ purpose: 'CONFIRM' })),
    actOnCrmBookingLink: record('actLink', () => ({ view: { purpose: 'CONFIRM' }, links: [], replayed: false })),
}));

import { NextRequest } from 'next/server';
import { CrmBookingScheduleStatus, CrmBookingStatus } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import { CRM_BOOKING_SCHEDULE_STATUS_VALUES, CRM_BOOKING_STATUS_VALUES } from '@/app-layer/schemas/crm/booking.schemas';
import { CRM_BOOKING_SCHEDULE_STATUSES } from '@/app-layer/usecases/crm/booking-schedules';
import { CRM_BOOKING_CANCEL_REASONS, CRM_BOOKING_OUTCOMES } from '@/app-layer/usecases/crm/bookings';
import * as schedules from '@/app/api/t/[tenantSlug]/crm/booking-schedules/route';
import * as schedule from '@/app/api/t/[tenantSlug]/crm/booking-schedules/[scheduleId]/route';
import * as slots from '@/app/api/t/[tenantSlug]/crm/booking-schedules/[scheduleId]/slots/route';
import * as adminSchedules from '@/app/api/t/[tenantSlug]/admin/crm/booking-schedules/route';
import * as adminSchedule from '@/app/api/t/[tenantSlug]/admin/crm/booking-schedules/[scheduleId]/route';
import * as bookings from '@/app/api/t/[tenantSlug]/crm/bookings/route';
import * as booking from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/route';
import * as cancel from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/cancel/route';
import * as outcome from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/outcome/route';
import * as links from '@/app/api/t/[tenantSlug]/crm/bookings/[bookingId]/links/route';
import * as link from '@/app/api/crm-booking/[token]/route';

function ctx(crm: Record<string, boolean> = {}) {
    const base = getPermissionsForRole('ADMIN');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, ...crm } },
        heldModules: ['CRM'],
    };
}
const json = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', ...headers },
    });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const sch = { params: Promise.resolve({ tenantSlug: 'acme', scheduleId: 'sch-1' }) };
const bk = { params: Promise.resolve({ tenantSlug: 'acme', bookingId: 'bk-1' }) };
const tok = { params: Promise.resolve({ token: `cbk_${'a'.repeat(43)}` }) };
const crm = '/api/t/acme/crm';
const admin = '/api/t/acme/admin/crm/booking-schedules';
const rules = {
    hostUserId: 'user-2',
    connectionId: 'conn-1',
    scheduleLabel: 'Демо',
    timeZone: 'Europe/Sofia',
    durationMinutes: 30,
    slotStepMinutes: 30,
    horizonDays: 14,
    holdMinutes: 60,
    weeklyHours: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
};
const holdBody = { scheduleId: 'sch-1', personId: 'per-1', startsAt: '2027-02-01T09:00:00.000Z' };

beforeEach(() => {
    calls.length = 0;
    replayed = false;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx());
});

describe('the request values', () => {
    it('are the enums and the usecases’ lists', () => {
        expect([...CRM_BOOKING_SCHEDULE_STATUS_VALUES].sort()).toEqual(Object.values(CrmBookingScheduleStatus).sort());
        expect([...CRM_BOOKING_STATUS_VALUES].sort()).toEqual(Object.values(CrmBookingStatus).sort());
        expect([...CRM_BOOKING_SCHEDULE_STATUSES]).toEqual([...CRM_BOOKING_SCHEDULE_STATUS_VALUES]);
        // The cancel and outcome bodies spell the same lists the usecases take.
        for (const reason of CRM_BOOKING_CANCEL_REASONS) {
            expect((jest.requireActual('@/app-layer/schemas/crm/booking.schemas') as typeof import('@/app-layer/schemas/crm/booking.schemas')).CrmBookingCancelBody.safeParse({ expectedVersion: 1, reason }).success).toBe(true);
        }
        for (const value of CRM_BOOKING_OUTCOMES) {
            expect((jest.requireActual('@/app-layer/schemas/crm/booking.schemas') as typeof import('@/app-layer/schemas/crm/booking.schemas')).CrmBookingOutcomeBody.safeParse({ expectedVersion: 1, outcome: value }).success).toBe(true);
        }
    });
});

describe('the seller routes', () => {
    it('ask crm.view to read and crm.accounts_manage to act, before any usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ view: false, accounts_manage: false }));
        expect((await schedules.GET(json(`${crm}/booking-schedules`, 'GET'), slug)).status).toBe(403);
        expect((await schedule.GET(json(`${crm}/booking-schedules/sch-1`, 'GET'), sch)).status).toBe(403);
        expect((await slots.GET(json(`${crm}/booking-schedules/sch-1/slots`, 'GET'), sch)).status).toBe(403);
        expect((await bookings.GET(json(`${crm}/bookings`, 'GET'), slug)).status).toBe(403);
        expect((await booking.GET(json(`${crm}/bookings/bk-1`, 'GET'), bk)).status).toBe(403);
        expect((await bookings.POST(json(`${crm}/bookings`, 'POST', { ...holdBody, commandId: 'cmd-12345678' }), slug)).status).toBe(403);
        expect((await cancel.POST(json(`${crm}/bookings/bk-1/cancel`, 'POST', { expectedVersion: 1 }), bk)).status).toBe(403);
        expect((await outcome.POST(json(`${crm}/bookings/bk-1/outcome`, 'POST', { expectedVersion: 1, outcome: 'ATTENDED' }), bk)).status).toBe(403);
        expect((await links.POST(json(`${crm}/bookings/bk-1/links`, 'POST', { commandId: 'cmd-12345678' }), bk)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('read schedules, slots and bookings with their filters', async () => {
        expect((await schedules.GET(json(`${crm}/booking-schedules`, 'GET'), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'listSchedules' });
        expect((await slots.GET(json(`${crm}/booking-schedules/sch-1/slots?fromDate=2027-02-01&days=7&x=1`, 'GET'), sch)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'slots', args: [expect.anything(), 'sch-1', { fromDate: '2027-02-01', days: 7 }] });
        expect((await slots.GET(json(`${crm}/booking-schedules/sch-1/slots?days=seven`, 'GET'), sch)).status).toBe(400);
        expect((await bookings.GET(json(`${crm}/bookings?status=HELD&conflictsOnly=true&scheduleId=sch-1`, 'GET'), slug)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'list', args: [expect.anything(), { status: 'HELD', conflictsOnly: true, scheduleId: 'sch-1' }] });
        expect((await bookings.GET(json(`${crm}/bookings?status=BOOKED`, 'GET'), slug)).status).toBe(400);
        expect((await booking.GET(json(`${crm}/bookings/bk-1`, 'GET'), bk)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'get', args: [expect.anything(), 'bk-1'] });
        expect(calls).toHaveLength(4);
    });

    it('hold with the command from the body or the header, 201 new and 200 replayed, refusing anything else in the body', async () => {
        const created = await bookings.POST(json(`${crm}/bookings`, 'POST', { ...holdBody, commandId: 'cmd-body-1' }), slug);
        expect(created.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'hold', args: [expect.anything(), { ...holdBody, commandId: 'cmd-body-1' }] });
        replayed = true;
        const again = await bookings.POST(json(`${crm}/bookings`, 'POST', holdBody, { 'Idempotency-Key': 'cmd-head-1' }), slug);
        expect(again.status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'hold', args: [expect.anything(), { ...holdBody, commandId: 'cmd-head-1' }] });
        for (const body of [
            { ...holdBody, status: 'CONFIRMED' },
            { ...holdBody, holdExpiresAt: '2027-02-02T00:00:00Z' },
            { ...holdBody, hostUserId: 'user-2' },
            { ...holdBody, endsAt: '2027-02-01T10:00:00Z' },
            { ...holdBody, tenantId: 'tenant-B' },
            { scheduleId: 'sch-1', startsAt: holdBody.startsAt },
        ]) {
            expect((await bookings.POST(json(`${crm}/bookings`, 'POST', body), slug)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
    });

    it('cancel, record an outcome and issue links, each with a strict body', async () => {
        expect((await cancel.POST(json(`${crm}/bookings/bk-1/cancel`, 'POST', { expectedVersion: 2, reason: 'OTHER' }), bk)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'cancel', args: [expect.anything(), 'bk-1', { expectedVersion: 2, reason: 'OTHER' }] });
        for (const body of [{}, { expectedVersion: 2, reason: 'BORED' }, { expectedVersion: 2, cancelledBy: 'CUSTOMER' }]) {
            expect((await cancel.POST(json(`${crm}/bookings/bk-1/cancel`, 'POST', body), bk)).status).toBe(400);
        }
        expect((await outcome.POST(json(`${crm}/bookings/bk-1/outcome`, 'POST', { expectedVersion: 3, outcome: 'NO_SHOW' }), bk)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'outcome', args: [expect.anything(), 'bk-1', { expectedVersion: 3, outcome: 'NO_SHOW' }] });
        for (const body of [{ expectedVersion: 3, outcome: 'CANCELLED' }, { expectedVersion: 3, outcome: 'ATTENDED', outcomeAt: '2027-01-01T00:00:00Z' }]) {
            expect((await outcome.POST(json(`${crm}/bookings/bk-1/outcome`, 'POST', body), bk)).status).toBe(400);
        }
        expect((await links.POST(json(`${crm}/bookings/bk-1/links`, 'POST', {}, { 'Idempotency-Key': 'cmd-link-1' }), bk)).status).toBe(201);
        expect(calls[2]).toMatchObject({ fn: 'links', args: [expect.anything(), 'bk-1', { commandId: 'cmd-link-1' }] });
        replayed = true;
        expect((await links.POST(json(`${crm}/bookings/bk-1/links`, 'POST', { commandId: 'cmd-link-1' }), bk)).status).toBe(200);
        expect((await links.POST(json(`${crm}/bookings/bk-1/links`, 'POST', { commandId: 'cmd-link-1', purpose: 'CANCEL' }), bk)).status).toBe(400);
        expect(calls).toHaveLength(4);
    });
});

describe('the schedule settings', () => {
    it('ask crm.team_manage before any usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx({ team_manage: false }));
        expect((await adminSchedules.GET(json(admin, 'GET'), slug)).status).toBe(403);
        expect((await adminSchedules.POST(json(admin, 'POST', rules), slug)).status).toBe(403);
        expect((await adminSchedule.GET(json(`${admin}/sch-1`, 'GET'), sch)).status).toBe(403);
        expect((await adminSchedule.PATCH(json(`${admin}/sch-1`, 'PATCH', { expectedVersion: 1, status: 'PAUSED' }), sch)).status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('list every schedule, add one and change one, refusing what a manager does not set', async () => {
        expect((await adminSchedules.GET(json(admin, 'GET'), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'listSchedules', args: [expect.anything(), { includeInactive: true }] });
        const created = await adminSchedules.POST(json(admin, 'POST', rules), slug);
        expect(created.status).toBe(201);
        expect(calls[1]).toMatchObject({ fn: 'createSchedule', args: [expect.anything(), rules] });
        for (const body of [
            { ...rules, status: 'PAUSED' },
            { ...rules, version: 2 },
            { ...rules, tenantId: 'tenant-B' },
            { ...rules, busy: [] },
            { ...rules, weeklyHours: [{ weekday: 1, startMinute: 540, endMinute: 1020, label: 'x' }] },
            { ...rules, durationMinutes: '30' },
        ]) {
            expect((await adminSchedules.POST(json(admin, 'POST', body), slug)).status).toBe(400);
        }
        const change = { expectedVersion: 2, status: 'PAUSED', holdMinutes: 30 };
        expect((await adminSchedule.PATCH(json(`${admin}/sch-1`, 'PATCH', change), sch)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'updateSchedule', args: [expect.anything(), 'sch-1', change] });
        for (const body of [{}, { expectedVersion: 2, hostUserId: 'user-3' }, { expectedVersion: 2, connectionId: 'conn-2' }, { expectedVersion: 2, status: 'DELETED' }]) {
            expect((await adminSchedule.PATCH(json(`${admin}/sch-1`, 'PATCH', body), sch)).status).toBe(400);
        }
        expect(calls).toHaveLength(3);
    });
});

describe('the customer’s link', () => {
    it('reads and acts with no session, is never cached, and takes only a new start', async () => {
        const read = await link.GET(json(`/api/crm-booking/x?fromDate=2027-02-01&other=1`, 'GET'), tok);
        expect(read.status).toBe(200);
        expect(read.headers.get('cache-control')).toBe('private, no-store');
        expect(read.headers.get('x-robots-tag')).toBe('noindex, nofollow');
        expect(read.headers.get('referrer-policy')).toBe('no-referrer');
        expect(calls[0]).toMatchObject({ fn: 'readLink', args: [`cbk_${'a'.repeat(43)}`, { fromDate: '2027-02-01' }] });

        const act = await link.POST(json(`/api/crm-booking/x`, 'POST', { startsAt: '2027-02-01T10:00:00.000Z' }), tok);
        expect(act.status).toBe(200);
        expect(act.headers.get('cache-control')).toBe('private, no-store');
        expect(calls[1]).toMatchObject({ fn: 'actLink', args: [`cbk_${'a'.repeat(43)}`, { startsAt: '2027-02-01T10:00:00.000Z' }] });
        for (const body of [{ status: 'CONFIRMED' }, { personId: 'per-1' }, { startsAt: '2027-02-01T10:00:00Z', tenantId: 'tenant-A' }]) {
            expect((await link.POST(json(`/api/crm-booking/x`, 'POST', body), tok)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
        expect(getTenantCtxMock).not.toHaveBeenCalled();
    });
});
