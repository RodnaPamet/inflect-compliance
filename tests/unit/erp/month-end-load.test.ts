import { localDatabaseRefusal, readTimes, sizesOf } from '../../../scripts/erp-month-end-load';

describe('where the month-end load may run', () => {
    it.each(['postgresql://u:p@localhost:5432/x', 'postgresql://u:p@127.0.0.1/x', 'postgresql://u:p@[::1]:5432/x'])('takes %s', (address) => {
        expect(localDatabaseRefusal(address)).toBeNull();
    });

    it.each([
        'postgresql://u:p@db.example.test:5432/x', 'postgresql://u:p@localhost.example.test/x', 'postgresql://localhost@db.example.test/x',
        'postgresql://u:p@localhost/x?host=db.example.test', 'postgresql://u:p@10.0.0.5/x', '', undefined,
    ])('refuses %s', (address) => {
        expect(localDatabaseRefusal(address)).not.toBeNull();
    });
});

describe('its sizes', () => {
    it('are the usual ones until said otherwise', () => {
        expect(sizesOf([])).toEqual({ invoices: 2_000, journalLines: 5_000, movements: 3_000, payslips: 100 });
        expect(sizesOf(['--invoices', '50', '--keep'])).toMatchObject({ invoices: 50, journalLines: 5_000 });
    });

    it.each(['0', '-5', '12.5', 'many', undefined])('refuse %s', (value) => {
        expect(() => sizesOf(['--movements', ...(value === undefined ? [] : [value])])).toThrow('--movements takes a whole number');
    });
});

describe('the times it prints', () => {
    const reads = Array.from({ length: 20 }, (_, i) => ({ at: i, ms: i + 1 }));

    it('are ranks of what was measured in the window', () => {
        expect(readTimes(reads)).toEqual({ reads: 20, p50Ms: 10, p95Ms: 19, maxMs: 20 });
        expect(readTimes(reads, 0, 2)).toEqual({ reads: 2, p50Ms: 1, p95Ms: 2, maxMs: 2 });
    });

    it('are none, never zero, when nothing was read', () => {
        expect(readTimes(reads, 100)).toEqual({ reads: 0, p50Ms: null, p95Ms: null, maxMs: null });
    });
});
