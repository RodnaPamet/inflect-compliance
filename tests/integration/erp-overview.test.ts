/**
 * The ERP home's figures against the real database: what one company posted
 * and nothing else. A company with an empty ERP gets no figure, a draft counts
 * for nothing, and another company's books are never in the totals.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { importErpOpening, postErpJournal } from '@/app-layer/usecases/erp/journals';
import { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { getErpOverview } from '@/app-layer/usecases/erp/overview';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpov');

beforeAll(() => w.setUp());
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpDimensionValue.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

it('goes from an empty company to its own posted totals, and shows them to no other company', async () => {
    const owner = await w.ctxOf(w.T1, 'owner');
    const reader = await w.ctxOf(w.T1, 'reader');
    expect(await getErpOverview(reader)).toEqual({ book: null, otherBooks: 0, window: null, tooLarge: false, currencies: [] });

    const book = await createErpBook(owner, { code: 'OV1', entityLabel: 'Overview Test AD', taxpayerId: '200000251', openingPeriod: '2026-01' });
    for (const [code, nature] of [['501', 'DEBIT'], ['101', 'CREDIT']] as const) {
        await createErpAccount(owner, book.id, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01' });
    }
    const draft = await importErpOpening(owner, book.id, {
        entryDate: '2026-01-01',
        memo: 'Opening balances',
        lines: [
            { accountCode: '501', side: 'DEBIT', amount: '1234.56' },
            { accountCode: '101', side: 'CREDIT', amount: '1234.56' },
        ],
    });
    // A draft is not in the books.
    expect(await getErpOverview(reader)).toMatchObject({ book: { id: book.id, code: 'OV1' }, currencies: [] });

    await postErpJournal(await w.ctxOf(w.T1, 'controller'), draft.id, { expectedVersion: 1 });
    const overview = await getErpOverview(reader);
    expect(overview.currencies).toEqual([{ currency: 'EUR', accounts: 2, debit: '1234.56', credit: '1234.56', balanced: true }]);
    // The same window and totals the general ledger opens on.
    const ledger = await getErpTrialBalance(reader, book.id);
    expect(overview.window).toEqual(ledger.window);
    expect(overview.currencies[0]).toMatchObject({ debit: ledger.currencies[0].totals.debit, credit: ledger.currencies[0].totals.credit });

    // Another company sees none of it, and one without ERP is refused.
    expect(await getErpOverview(await w.ctxOf(w.T2, 'owner2'))).toMatchObject({ book: null, currencies: [] });
    expect(await reasonOf(getErpOverview(await w.ctxOf(w.T3, 'owner3')))).toBe(MODULE_NOT_GRANTED);
});
