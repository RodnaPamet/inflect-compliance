/* eslint-disable @typescript-eslint/no-explicit-any -- fake Prisma delegates */
/**
 * CRM's part of the data subject register (F4 step 1): a handler records a
 * request only for a contact they may open, and the register names a contact
 * only to a reader who may open it. Platform reaches it only through its hook.
 */
const assertCrm = jest.fn(async () => undefined);
jest.mock('@/app-layer/usecases/crm/policy', () => {
    const actual = jest.requireActual('@/app-layer/usecases/crm/policy');
    return { ...actual, assertCrm: (...a: unknown[]) => (assertCrm as any)(...a) };
});

import { crmDataSubjects } from '@/app-layer/usecases/crm/data-subjects';
import { dataSubjectContactHook } from '@/app-layer/usecases/data-subject-hooks';
import type { DataSubjectContactHook } from '@/app-layer/usecases/data-subject-types';
import { makeRequestContext } from '../../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';

const db: any = { crmPerson: { findFirst: jest.fn(), findMany: jest.fn() } };

function ctxWithCrmView(view: boolean): RequestContext {
    const base = makeRequestContext('ADMIN');
    return { ...base, appPermissions: { ...base.appPermissions, crm: { ...(base.appPermissions as any).crm, view } } } as RequestContext;
}

beforeEach(() => jest.clearAllMocks());

describe("CRM's data subject step", () => {
    it('is the step Platform reaches through its hook', () => {
        const hook: DataSubjectContactHook = dataSubjectContactHook();
        expect(hook).toBe(crmDataSubjects);
    });

    it('records a contact only after the CRM read is granted, and as the handler sees it', async () => {
        const ctx = ctxWithCrmView(true);
        db.crmPerson.findFirst.mockResolvedValue({ id: 'p-1', fullName: 'Petar' });
        await expect(crmDataSubjects.findContactToRecord(db, ctx, 'p-1')).resolves.toEqual({ id: 'p-1', name: 'Petar' });
        expect(assertCrm).toHaveBeenCalledWith(ctx, 'view', 'CrmPerson', 'p-1');
        expect(db.crmPerson.findFirst.mock.calls[0][0].where).toEqual({
            id: 'p-1',
            tenantId: ctx.tenantId,
            OR: [{ visibility: 'TEAM' }, { visibility: 'PRIVATE', ownerUserId: ctx.userId }],
        });
    });

    it('answers nothing for a contact the handler may not open', async () => {
        db.crmPerson.findFirst.mockResolvedValue(null);
        await expect(crmDataSubjects.findContactToRecord(db, ctxWithCrmView(true), 'p-private')).resolves.toBeNull();
    });

    it('refuses before any read when the CRM read is refused', async () => {
        assertCrm.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 403 }));
        await expect(crmDataSubjects.findContactToRecord(db, ctxWithCrmView(false), 'p-1')).rejects.toMatchObject({ status: 403 });
        expect(db.crmPerson.findFirst).not.toHaveBeenCalled();
    });

    it('names contacts only to a reader who may open them', async () => {
        const ctx = ctxWithCrmView(true);
        db.crmPerson.findMany.mockResolvedValue([{ id: 'p-1', fullName: 'Petar' }]);
        const names = await crmDataSubjects.describeContacts(db, ctx, ['p-1', 'p-2']);
        expect([...names.values()]).toEqual([
            { id: 'p-1', name: 'Petar' },
            { id: 'p-2', name: null },
        ]);
        expect(db.crmPerson.findMany.mock.calls[0][0].where.OR).toEqual([
            { visibility: 'TEAM' },
            { visibility: 'PRIVATE', ownerUserId: ctx.userId },
        ]);
    });

    it('names nobody, and reads nothing, for a reader without the CRM read', async () => {
        const names = await crmDataSubjects.describeContacts(db, ctxWithCrmView(false), ['p-1']);
        expect([...names.values()]).toEqual([{ id: 'p-1', name: null }]);
        expect(db.crmPerson.findMany).not.toHaveBeenCalled();
    });
});
