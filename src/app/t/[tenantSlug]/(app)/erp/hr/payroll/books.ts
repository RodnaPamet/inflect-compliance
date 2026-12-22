/**
 * The employers a payroll reader may choose between (Inflect Business P23).
 * Server only. There is no list for the payroll key alone, so the page takes
 * the one the person may read: the employers HR works with, or the
 * accountant's books. Nobody holding neither is shown a book's name.
 */
import type { RequestContext } from '@/app-layer/types';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { readHrEmployers } from '@/app-layer/usecases/erp/hr/employers';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import type { HrAccess } from '@/lib/erp/hr/wire';
import type { PayrollBook } from './payroll-ui';

export async function readPayrollBooks(ctx: RequestContext, access: Pick<HrAccess, 'manage'>): Promise<PayrollBook[]> {
    const books = access.manage ? (await readHrEmployers(ctx)).books : holdsErpKey(ctx, 'view') ? await listErpBooks(ctx) : [];
    return books.map(({ id, code, entityLabel }) => ({ id, code, label: entityLabel }));
}
