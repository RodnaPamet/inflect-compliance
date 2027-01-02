/** The one place labour records are read and written (P32.3): numbered, never edited, the last one in force. */
import type { RequestContext } from '@/app-layer/types';
import { labourRecordsInTx, labourText, writeLabourRecordInTx } from '@/app-layer/usecases/erp/hr/labour-records';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../../helpers/make-context';

const ctx: RequestContext = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u1' });
const row = (recordNo: number, months: number) => ({
    employmentId: 'e1', subjectKey: 'service', recordNo, labourFacts: JSON.stringify({ months, evidence: 'Синтетична книжка' }), recordedByUserId: 'u0', recordedAt: new Date('2027-01-02T10:00:00Z'),
});
function dbWith(rows: unknown[]) {
    const findMany = jest.fn().mockResolvedValue(rows);
    const create = jest.fn().mockResolvedValue({ id: 'new' });
    return { db: { erpLabourRecord: { findMany, create } } as unknown as PrismaTx, findMany, create };
}
const ABOUT = { recordKind: 'SERVICE_BEFORE', employmentId: 'e1', subjectKey: 'service' } as const;

describe('labour records', () => {
    it('reads the last record of each subject, in this workspace, and asks nothing about nobody', async () => {
        const { db, findMany } = dbWith([row(3, 9)]);
        const found = await labourRecordsInTx(db, 't1', 'SERVICE_BEFORE', ['e1'], ['service']);
        expect(found.get('e1')?.get('service')).toMatchObject({ recordNo: 3, facts: { months: 9 } });
        expect(findMany.mock.calls[0]![0]).toMatchObject({
            where: { tenantId: 't1', recordKind: 'SERVICE_BEFORE', employmentId: { in: ['e1'] }, subjectKey: { in: ['service'] } },
            distinct: ['employmentId', 'subjectKey'], orderBy: [{ employmentId: 'asc' }, { subjectKey: 'asc' }, { recordNo: 'desc' }],
        });
        expect((await labourRecordsInTx(db, 't1', 'SERVICE_BEFORE', [])).size).toBe(0);
        expect((await labourRecordsInTx(db, 't1', 'SERVICE_BEFORE', ['e1'], [])).size).toBe(0);
        expect(findMany).toHaveBeenCalledTimes(1);
    });

    it('names a year of shifts as one parameter, and reads what was found by id', async () => {
        const { db, findMany } = dbWith([]);
        const queryRaw = jest.fn(async (..._query: unknown[]) => [{ id: 'r1' }]);
        await labourRecordsInTx(Object.assign(db, { $queryRaw: queryRaw }), 't1', 'OVERTIME_CASE', ['e1'], Array.from({ length: 10_001 }, (_, i) => `s${i % 10_000}`));
        expect(queryRaw.mock.calls[0].slice(1).map((v) => (Array.isArray(v) ? v.length : v))).toEqual(['t1', 'OVERTIME_CASE', 1, 10_000, 20_001]);
        expect(findMany.mock.calls.map(([q]) => q.where)).toEqual([{ tenantId: 't1', recordKind: 'OVERTIME_CASE', employmentId: { in: ['e1'] }, id: { in: ['r1'] } }]);
    });

    it('writes the next number, by whoever wrote it', async () => {
        const { db, create } = dbWith([row(1, 5)]);
        expect(await writeLabourRecordInTx(db, ctx, ABOUT, { months: 6, evidence: 'Синтетична книжка' }, 1)).toEqual({ id: 'new', recordNo: 2, replayed: false });
        expect(create.mock.calls[0]![0].data).toMatchObject({ tenantId: 't1', ...ABOUT, recordNo: 2, recordedByUserId: 'u1' });
    });

    it('changes nothing when the facts in force are written again, in any order of their fields', async () => {
        const { db, create } = dbWith([row(1, 5)]);
        expect(await writeLabourRecordInTx(db, ctx, ABOUT, { evidence: 'Синтетична книжка', months: 5 }, 0)).toEqual({ id: null, recordNo: 1, replayed: true });
        expect(create).not.toHaveBeenCalled();
    });

    it('refuses a write over a record the person has not seen', async () => {
        const { db, create } = dbWith([row(2, 5)]);
        await expect(writeLabourRecordInTx(db, ctx, ABOUT, { months: 7, evidence: 'Синтетична книжка' }, 1)).rejects.toMatchObject({ status: 409 });
        expect(create).not.toHaveBeenCalled();
    });

    it('keeps typed lines as plain text and refuses an empty or an overlong one', () => {
        expect(labourText('  <b>Заповед 4</b> ', 'orderNumber')).toBe('Заповед 4');
        for (const bad of ['   ', '<i></i>', 'а'.repeat(501)]) expect(() => labourText(bad, 'orderNumber')).toThrow('Write between 1 and 500 characters.');
    });
});
