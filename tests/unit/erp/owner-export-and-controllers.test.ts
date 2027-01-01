import type { PrismaTx } from '@/lib/db-context';
import { controllerFor, readErpControllersInTx, type ErpController } from '@/app-layer/usecases/erp/cutover/controllers';
import { readErpExportPage } from '@/app-layer/usecases/erp/owner-export';

const person = (userId: string, approves: boolean, over: Partial<ErpController['may']> = {}): ErpController => ({
    userId, approves, may: { BOOKS: true, TREASURY: false, PAYROLL: false, MEDICAL: false, ...over },
});

describe('who a task about the books is given to', () => {
    const people = [person('reads', false), person('approves', true), person('pays', false, { TREASURY: true }), person('both', true, { TREASURY: true })];

    it('is the person who sent it, while they may still see it', () => {
        expect(controllerFor(people, 'TREASURY', 'pays')).toBe('pays');
        expect(controllerFor(people, 'TREASURY', 'reads')).toBe('both');
        expect(controllerFor(people, 'TREASURY', 'left')).toBe('both');
    });

    it('is an approver when nobody sent it, and still one when no approver may see it', () => {
        expect(controllerFor(people)).toBe('approves');
        expect(controllerFor(people, 'MEDICAL')).toBe('approves');
        expect(controllerFor([person('reads', false)])).toBeNull();
        expect(controllerFor([])).toBeNull();
    });

    it('counts illness only for somebody who also sees pay', async () => {
        const member = (userId: string, role: string, restrictedAccess: string[]) => ({ userId, role, restrictedAccess, customRole: null });
        const db = { tenantMembership: { findMany: async () => [
            member('owner', 'OWNER', []), member('nurse', 'ADMIN', ['erp.medical_view']), member('payroll', 'ADMIN', ['erp.medical_view', 'erp.payroll_view']),
        ] }, tenant: { findUnique: async () => null } } as unknown as PrismaTx; // no organization, so nobody needs a seat
        const found = new Map((await readErpControllersInTx(db, 't1')).map((p) => [p.userId, p.may]));
        expect(found.get('owner')).toEqual({ BOOKS: true, TREASURY: false, PAYROLL: false, MEDICAL: false });
        expect(found.get('nurse')).toMatchObject({ PAYROLL: false, MEDICAL: false });
        expect(found.get('payroll')).toMatchObject({ PAYROLL: true, MEDICAL: true });
    });
});

it('an export kind ERP does not declare reads nothing', async () => {
    await expect(readErpExportPage({} as PrismaTx, { tenantId: 't1', userId: 'u1' } as Parameters<typeof readErpExportPage>[1], 'everything', null, 10)).rejects.toThrow('Unknown ERP export kind');
});
