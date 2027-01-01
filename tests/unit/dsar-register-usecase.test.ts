/* eslint-disable @typescript-eslint/no-explicit-any -- fake Prisma delegates */
/**
 * `src/app-layer/usecases/dsar-register.ts` — the manual-fulfilment queue.
 *
 * The register's tenant isolation is proved against a real database in
 * `tests/integration/dsar-register-isolation.test.ts`. This file holds the
 * usecase's own decisions: who may read and write, what each move writes, the
 * audit action each move records, and the refusals that stop before a write.
 */
const db: any = {
    dataSubjectRequest: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    tenantMembership: { findFirst: jest.fn() },
    employee: { findFirst: jest.fn() },
};

const contactHook = { findContactToRecord: jest.fn(), describeContacts: jest.fn() };
jest.mock('@/app-layer/usecases/data-subject-hooks', () => ({ dataSubjectContactHook: () => contactHook }));

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (d: unknown) => unknown) => fn(db)),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn(async () => undefined) }));

import { listDsarRequests, recordDsarRequest, transitionDsarRequest } from '@/app-layer/usecases/dsar-register';
import { logEvent } from '@/app-layer/events/audit';
import { DSAR_AUDIT_ACTIONS, DSAR_REGISTER_CAP } from '@/lib/dsar';
import { makeRequestContext } from '../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';

const mockLog = logEvent as jest.Mock;

function ctxWith(dsar: { view?: boolean; manage?: boolean }): RequestContext {
    const base = makeRequestContext('ADMIN');
    return {
        ...base,
        appPermissions: {
            ...base.appPermissions,
            admin: {
                ...base.appPermissions.admin,
                compliance_dsar_view: dsar.view === true,
                compliance_dsar_manage: dsar.manage === true,
            },
        },
    } as RequestContext;
}

const viewer = ctxWith({ view: true });
const manager = ctxWith({ view: true, manage: true });

function raw(over: Record<string, unknown> = {}) {
    return {
        id: 'dsar-1',
        type: 'EXPORT',
        status: 'RECEIVED',
        requestedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedAt: null,
        completedAt: null,
        rejectionReason: null,
        fulfilmentNotes: null,
        subjectKind: 'ACCOUNT',
        crmPersonId: null,
        user: { id: 'u-sub', email: 'sub@example.com', name: 'Sub' },
        employee: null,
        handledBy: null,
        ...over,
    };
}

/**
 * An ACTIVE member who joined this workspace themselves, or a request recorded
 * here about an ACTIVE member who did not.
 */
const SCOPE = {
    OR: [
        {
            user: {
                tenantMemberships: { some: { tenantId: 'tenant-1', status: 'ACTIVE', acceptedAt: { not: null } } },
            },
        },
        {
            recordedInTenantId: 'tenant-1',
            user: { tenantMemberships: { some: { tenantId: 'tenant-1', status: 'ACTIVE' } } },
        },
        // An employee or a CRM contact (F4): the recording workspace's alone.
        { subjectKind: { not: 'ACCOUNT' }, recordedInTenantId: 'tenant-1' },
    ],
};

beforeEach(() => {
    jest.clearAllMocks();
    db.dataSubjectRequest.update.mockImplementation(async (args: any) => raw({ ...args.data, handledBy: { id: 'user-1', name: 'Admin' } }));
});

describe('listDsarRequests', () => {
    it('refuses a caller without the view key, before any read', async () => {
        await expect(listDsarRequests(ctxWith({}))).rejects.toMatchObject({ status: 403 });
        await expect(
            listDsarRequests({ ...viewer, appPermissions: undefined } as unknown as RequestContext),
        ).rejects.toMatchObject({ status: 403 });
        expect(db.dataSubjectRequest.findMany).not.toHaveBeenCalled();
    });

    it('scopes every read to the tenant ACTIVE members and reads one past the cap', async () => {
        db.dataSubjectRequest.findMany.mockResolvedValue([raw()]);
        await listDsarRequests(viewer);
        const args = db.dataSubjectRequest.findMany.mock.calls[0][0];
        expect(args.where).toEqual(SCOPE);
        expect(args.take).toBe(DSAR_REGISTER_CAP + 1);
    });

    it('adds the status filter only when one is given', async () => {
        db.dataSubjectRequest.findMany.mockResolvedValue([]);
        await listDsarRequests(viewer, { status: 'VERIFIED' });
        expect(db.dataSubjectRequest.findMany.mock.calls[0][0].where.status).toBe('VERIFIED');
    });

    it('maps a row whose subject was erased to a null subject, and names the handler', async () => {
        db.dataSubjectRequest.findMany.mockResolvedValue([
            raw({ user: null, handledBy: { id: 'h-1', name: 'Handler' } }),
            raw({ id: 'dsar-2' }),
        ]);
        const rows = await listDsarRequests(viewer);
        expect(rows[0].subject).toBeNull();
        expect(rows[0].handledBy).toEqual({ id: 'h-1', name: 'Handler' });
        expect(rows[1].subject).toEqual({ kind: 'ACCOUNT', id: 'u-sub', email: 'sub@example.com', name: 'Sub' });
        expect(rows[1].handledBy).toBeNull();
    });
});

describe('recordDsarRequest', () => {
    it('refuses a caller who can only view', async () => {
        await expect(recordDsarRequest(viewer, { subject: { kind: 'ACCOUNT', userId: 'u-sub' }, type: 'EXPORT' })).rejects.toMatchObject({ status: 403 });
        expect(db.tenantMembership.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a subject who is not an ACTIVE member of this tenant, writing nothing', async () => {
        db.tenantMembership.findFirst.mockResolvedValue(null);
        await expect(recordDsarRequest(manager, { subject: { kind: 'ACCOUNT', userId: 'u-x' }, type: 'ERASURE' })).rejects.toMatchObject({ status: 404 });
        expect(db.tenantMembership.findFirst.mock.calls[0][0].where).toEqual({
            tenantId: 'tenant-1',
            userId: 'u-x',
            status: 'ACTIVE',
        });
        expect(db.dataSubjectRequest.create).not.toHaveBeenCalled();
        expect(mockLog).not.toHaveBeenCalled();
    });

    it('records a RECEIVED request with sanitised notes and audits it by id', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ id: 'm-1' });
        db.dataSubjectRequest.create.mockImplementation(async (args: any) => raw({ ...args.data, id: 'dsar-9' }));
        const row = await recordDsarRequest(manager, {
            subject: { kind: 'ACCOUNT', userId: 'u-sub' },
            type: 'ERASURE',
            notes: 'Arrived by post <script>alert(1)</script>',
        });
        const data = db.dataSubjectRequest.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            userId: 'u-sub',
            type: 'ERASURE',
            status: 'RECEIVED',
            recordedInTenantId: 'tenant-1',
        });
        expect(data.fulfilmentNotes).not.toContain('<script>');
        expect(data.fulfilmentNotes).toContain('Arrived by post');
        expect(row.id).toBe('dsar-9');
        expect(mockLog.mock.calls[0][2]).toMatchObject({
            action: DSAR_AUDIT_ACTIONS.REQUESTED,
            entityId: 'dsar-9',
            detailsJson: { targetUserId: 'u-sub' },
        });
    });

    it('stores no notes when none, or null, are given', async () => {
        db.tenantMembership.findFirst.mockResolvedValue({ id: 'm-1' });
        db.dataSubjectRequest.create.mockImplementation(async (args: any) => raw(args.data));
        await recordDsarRequest(manager, { subject: { kind: 'ACCOUNT', userId: 'u-sub' }, type: 'EXPORT' });
        await recordDsarRequest(manager, { subject: { kind: 'ACCOUNT', userId: 'u-sub' }, type: 'EXPORT', notes: null });
        expect(db.dataSubjectRequest.create.mock.calls[0][0].data.fulfilmentNotes).toBeNull();
        expect(db.dataSubjectRequest.create.mock.calls[1][0].data.fulfilmentNotes).toBeNull();
    });
});

describe('transitionDsarRequest', () => {
    it('refuses a caller who can only view', async () => {
        await expect(transitionDsarRequest(viewer, 'dsar-1', { to: 'VERIFIED' })).rejects.toMatchObject({ status: 403 });
        expect(db.dataSubjectRequest.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a rejection with no reason, or one off the list, before any read', async () => {
        await expect(transitionDsarRequest(manager, 'dsar-1', { to: 'REJECTED' })).rejects.toMatchObject({ status: 400 });
        await expect(
            transitionDsarRequest(manager, 'dsar-1', { to: 'REJECTED', reason: 'we did not feel like it' }),
        ).rejects.toMatchObject({ status: 400 });
        expect(db.dataSubjectRequest.findFirst).not.toHaveBeenCalled();
    });

    it('reads the request through the member scope and answers 404 for one it does not see', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue(null);
        await expect(transitionDsarRequest(manager, 'dsar-other', { to: 'VERIFIED' })).rejects.toMatchObject({ status: 404 });
        expect(db.dataSubjectRequest.findFirst.mock.calls[0][0].where).toEqual({
            id: 'dsar-other',
            ...SCOPE,
        });
        expect(db.dataSubjectRequest.update).not.toHaveBeenCalled();
    });

    it('refuses a move the state machine does not allow, writing nothing', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsar-1', status: 'RECEIVED', userId: 'u-sub' });
        await expect(transitionDsarRequest(manager, 'dsar-1', { to: 'COMPLETED' })).rejects.toThrow(
            'Cannot move a request from RECEIVED to COMPLETED.',
        );
        expect(db.dataSubjectRequest.update).not.toHaveBeenCalled();
        expect(mockLog).not.toHaveBeenCalled();
    });

    it('VERIFIED stamps verifiedAt, names the handler and leaves the notes alone', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsar-1', status: 'RECEIVED', userId: 'u-sub' });
        await transitionDsarRequest(manager, 'dsar-1', { to: 'VERIFIED' });
        const data = db.dataSubjectRequest.update.mock.calls[0][0].data;
        expect(data.status).toBe('VERIFIED');
        expect(data.handledById).toBe('user-1');
        expect(data.verifiedAt).toBeInstanceOf(Date);
        expect('fulfilmentNotes' in data).toBe(false);
        expect('completedAt' in data).toBe(false);
        expect('rejectionReason' in data).toBe(false);
        expect(mockLog.mock.calls[0][2].action).toBe(DSAR_AUDIT_ACTIONS.VERIFIED);
        expect(mockLog.mock.calls[0][2].detailsJson).toMatchObject({ fromStatus: 'RECEIVED', toStatus: 'VERIFIED' });
        expect('reason' in mockLog.mock.calls[0][2].detailsJson).toBe(false);
    });

    it('IN_PROGRESS is audited as started, and a notes value of null clears the notes', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsar-1', status: 'VERIFIED', userId: 'u-sub' });
        await transitionDsarRequest(manager, 'dsar-1', { to: 'IN_PROGRESS', notes: null });
        expect(db.dataSubjectRequest.update.mock.calls[0][0].data.fulfilmentNotes).toBeNull();
        expect(mockLog.mock.calls[0][2].action).toBe(DSAR_AUDIT_ACTIONS.STARTED);
    });

    it('COMPLETED stamps completedAt and replaces the notes with sanitised text', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsar-1', status: 'IN_PROGRESS', userId: 'u-sub' });
        const row = await transitionDsarRequest(manager, 'dsar-1', {
            to: 'COMPLETED',
            notes: 'Export sent <img src=x onerror=alert(1)>',
        });
        const data = db.dataSubjectRequest.update.mock.calls[0][0].data;
        expect(data.completedAt).toBeInstanceOf(Date);
        expect(data.fulfilmentNotes).toContain('Export sent');
        expect(data.fulfilmentNotes).not.toContain('onerror');
        expect('exportUrl' in data).toBe(false);
        expect(mockLog.mock.calls[0][2].action).toBe(DSAR_AUDIT_ACTIONS.COMPLETED);
        expect(row.handledBy).toEqual({ id: 'user-1', name: 'Admin' });
    });

    it('REJECTED stores the listed reason and puts it in the audit row', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsar-1', status: 'VERIFIED', userId: 'u-sub' });
        await transitionDsarRequest(manager, 'dsar-1', { to: 'REJECTED', reason: 'last_owner' });
        expect(db.dataSubjectRequest.update.mock.calls[0][0].data.rejectionReason).toBe('last_owner');
        expect(mockLog.mock.calls[0][2].action).toBe(DSAR_AUDIT_ACTIONS.REJECTED);
        expect(mockLog.mock.calls[0][2].detailsJson.reason).toBe('last_owner');
    });

    it('CANCELED is audited as cancelled', async () => {
        db.dataSubjectRequest.findFirst.mockResolvedValue({ id: 'dsar-1', status: 'RECEIVED', userId: 'u-sub' });
        await transitionDsarRequest(manager, 'dsar-1', { to: 'CANCELED' });
        expect(mockLog.mock.calls[0][2].action).toBe(DSAR_AUDIT_ACTIONS.CANCELED);
        expect(mockLog.mock.calls[0][2].detailsJson.targetUserId).toBe('u-sub');
    });
});

describe('a request about an employee or a CRM contact (F4)', () => {
    it('records an employee of this workspace, and names them by id in the audit row', async () => {
        db.employee.findFirst.mockResolvedValue({ id: 'emp-1' });
        db.dataSubjectRequest.create.mockImplementation(async (args: any) =>
            raw({ ...args.data, id: 'dsar-e', user: null, employee: { id: 'emp-1', fullName: 'Ana', workEmail: 'ana@example.com' } }),
        );
        const row = await recordDsarRequest(manager, { subject: { kind: 'EMPLOYEE', employeeId: 'emp-1' }, type: 'EXPORT' });
        expect(db.employee.findFirst.mock.calls[0][0].where).toEqual({ id: 'emp-1', tenantId: 'tenant-1' });
        expect(db.dataSubjectRequest.create.mock.calls[0][0].data).toMatchObject({
            subjectKind: 'EMPLOYEE',
            employeeId: 'emp-1',
            recordedInTenantId: 'tenant-1',
        });
        expect(db.dataSubjectRequest.create.mock.calls[0][0].data.userId).toBeUndefined();
        expect(row.subject).toEqual({ kind: 'EMPLOYEE', id: 'emp-1', email: 'ana@example.com', name: 'Ana' });
        const details = mockLog.mock.calls[0][2].detailsJson;
        expect(details).toMatchObject({ subjectKind: 'EMPLOYEE', targetEmployeeId: 'emp-1' });
        expect(JSON.stringify(details)).not.toContain('Ana');
        expect(JSON.stringify(details)).not.toContain('ana@example.com');
    });

    it('refuses an employee the workspace does not hold, before any write', async () => {
        db.employee.findFirst.mockResolvedValue(null);
        await expect(
            recordDsarRequest(manager, { subject: { kind: 'EMPLOYEE', employeeId: 'emp-x' }, type: 'EXPORT' }),
        ).rejects.toMatchObject({ status: 404 });
        expect(db.dataSubjectRequest.create).not.toHaveBeenCalled();
    });

    it('records a CRM contact only through CRM, as the handler sees it', async () => {
        contactHook.findContactToRecord.mockResolvedValue({ id: 'p-1', name: 'Petar' });
        db.dataSubjectRequest.create.mockImplementation(async (args: any) => raw({ ...args.data, id: 'dsar-c', user: null }));
        const row = await recordDsarRequest(manager, { subject: { kind: 'CRM_CONTACT', crmPersonId: 'p-1' }, type: 'ERASURE' });
        expect(contactHook.findContactToRecord).toHaveBeenCalledWith(db, manager, 'p-1');
        expect(db.dataSubjectRequest.create.mock.calls[0][0].data).toMatchObject({ subjectKind: 'CRM_CONTACT', crmPersonId: 'p-1' });
        expect(row.subject).toEqual({ kind: 'CRM_CONTACT', id: 'p-1', email: null, name: 'Petar' });
        expect(mockLog.mock.calls[0][2].detailsJson).toMatchObject({ targetCrmPersonId: 'p-1' });
    });

    it('refuses a CRM contact the handler may not open, before any write', async () => {
        contactHook.findContactToRecord.mockResolvedValue(null);
        await expect(
            recordDsarRequest(manager, { subject: { kind: 'CRM_CONTACT', crmPersonId: 'p-private' }, type: 'EXPORT' }),
        ).rejects.toMatchObject({ status: 404 });
        expect(db.dataSubjectRequest.create).not.toHaveBeenCalled();
    });

    it('shows a CRM contact by name only where CRM says the reader may see it', async () => {
        db.dataSubjectRequest.findMany.mockResolvedValue([
            raw({ id: 'dsar-c1', subjectKind: 'CRM_CONTACT', crmPersonId: 'p-1', user: null }),
            raw({ id: 'dsar-c2', subjectKind: 'CRM_CONTACT', crmPersonId: 'p-2', user: null }),
        ]);
        contactHook.describeContacts.mockResolvedValue(
            new Map([
                ['p-1', { id: 'p-1', name: 'Petar' }],
                ['p-2', { id: 'p-2', name: null }],
            ]),
        );
        const rows = await listDsarRequests(viewer);
        expect(contactHook.describeContacts).toHaveBeenCalledWith(db, viewer, ['p-1', 'p-2']);
        expect(rows.map((r) => r.subject)).toEqual([
            { kind: 'CRM_CONTACT', id: 'p-1', email: null, name: 'Petar' },
            { kind: 'CRM_CONTACT', id: 'p-2', email: null, name: null },
        ]);
    });
});
