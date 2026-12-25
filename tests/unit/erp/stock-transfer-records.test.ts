/** How a transfer's units and an exception are read (Inflect Business P25.2b). */
import { breakdownOf, exceptionView, type ExceptionRow, type TransferLineRow } from '@/app-layer/usecases/erp/stock-transfer-records';
import { getPermissionsForRole } from '@/lib/permissions';
import { makeRequestContext } from '../../helpers/make-context';

const exception = (over: Partial<Record<keyof ExceptionRow, unknown>> = {}): ExceptionRow =>
    ({
        id: 'x1', transferLineId: 'l1', quantity: '1', state: 'OPEN', outcome: null, reportedByUserId: 'reporter', reportedAt: new Date(0), resolvedAt: null,
        transfer: { transferNumber: 1, fromWarehouseId: 'a', fromWarehouseCode: 'A' }, ...over,
    }) as unknown as ExceptionRow;

describe('where the units of a line are', () => {
    it('counts the exceptions of that line and no other', () => {
        const line = { id: 'l1', sent: '4', received: '1' } as unknown as TransferLineRow;
        const at = breakdownOf(line, [exception(), exception({ id: 'x2', transferLineId: 'l2', quantity: '2' })]);
        expect([at.arrived, at.inTransit, at.missing, at.receivable].map(String)).toEqual(['1000000', '3000000', '1000000', '2000000']);
    });
});

describe('what a person is offered on an exception', () => {
    const person = (userId: string, apiKeyId?: string) =>
        makeRequestContext('OWNER', { userId, apiKeyId, appPermissions: getPermissionsForRole('OWNER') });

    it('is a write-off to anybody who may approve but the reporter, and nothing to a key or once it is resolved', () => {
        expect(exceptionView(person('second'), exception()).can).toEqual({ resolve: true, writeOff: true });
        expect(exceptionView(person('reporter'), exception()).can).toEqual({ resolve: true, writeOff: false });
        expect(exceptionView(person('second', 'key-1'), exception()).can).toEqual({ resolve: false, writeOff: false });
        expect(exceptionView(person('second'), exception({ state: 'RESOLVED', outcome: 'FOUND', resolvedAt: new Date(0) })).can).toEqual({ resolve: false, writeOff: false });
    });
});
