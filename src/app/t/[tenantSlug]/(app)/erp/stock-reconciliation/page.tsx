import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { listErpStockExports } from '@/app-layer/usecases/erp/costing/exports';
import { getErpStockReconciliation, listErpGoodsNotBilled } from '@/app-layer/usecases/erp/costing/reconciliation';
import { holdsErpInventoryKey, holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { assetPeriods, currentAssetPeriod } from '@/lib/erp/assets/register-ui';
import { closeApproverPath } from '@/lib/erp/close/close-ui';
import { isDayText, notBilledPath, STOCK_EXPORT_PAGE_SIZE, stockCheckViewOf, stockExportsPath, stockMonthPath } from '@/lib/erp/costing/check-ui';
import { ERP_LEDGER_PAGE_SIZE, isPeriodText, toWire } from '@/lib/erp/ledger-ui';
import { ConflictError } from '@/lib/errors/types';
import { StockCheckClient } from './StockCheckClient';

export const dynamic = 'force-dynamic';

/** What a read gives, or null when the server refuses it; the browser asks again and shows why. */
async function unlessRefused<T>(read: Promise<T>): Promise<T | null> {
    try {
        return await read;
    } catch (err) {
        if (err instanceof ConflictError) return null;
        throw err;
    }
}

/**
 * The stock check of one ERP book (Inflect Business P26): a month's stock held
 * against the ledger before it is closed, the goods received and not billed,
 * and the files an outside auditor asks for. Read through the usecases the API
 * uses, for the book, the month and the day the URL names.
 */
export default async function ErpStockCheckPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const periods = book ? (await getErpBook(ctx, book.id)).periods.map((p) => ({ periodCode: p.periodCode, status: p.status })) : [];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());

    const view = stockCheckViewOf(first(sp.view));
    const askedPeriod = first(sp.period);
    const period = isPeriodText(askedPeriod) && assetPeriods(periods).some((p) => p.periodCode === askedPeriod) ? askedPeriod : null;
    const month = period ?? currentAssetPeriod(periods, today);
    const askedDay = first(sp.asOf);
    const asOf = isDayText(askedDay) ? askedDay : today;

    const check = book && month && view === 'month' ? await unlessRefused(getErpStockReconciliation(ctx, book.id, { periodCode: month, pageSize: ERP_LEDGER_PAGE_SIZE })) : null;
    const billed = book && view === 'billed' ? await unlessRefused(listErpGoodsNotBilled(ctx, book.id, { asOf, pageSize: ERP_LEDGER_PAGE_SIZE })) : null;
    const exports = book && view === 'exports' ? await unlessRefused(listErpStockExports(ctx, book.id, { limit: STOCK_EXPORT_PAGE_SIZE })) : null;
    const approver = book ? await getErpCloseApproverSetting(ctx, { bookId: book.id }) : null;

    // Only what the URL names: a default put here would draw a filter the
    // browser's first render does not have.
    const asFilter = { book: book?.id === asked ? asked : null, period };
    const serverFilters = Object.fromEntries(Object.entries(asFilter).filter((e): e is [string, string] => Boolean(e[1])));
    const person = isErpPerson(ctx);
    return (
        <StockCheckClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel }))}
            initialBookId={book?.id ?? null}
            initialPeriods={periods}
            today={today}
            initialView={view}
            initialAsOf={asOf}
            serverFilters={serverFilters}
            seeds={{
                month: { path: book && month ? stockMonthPath(book.id, month) : null, data: check ? toWire(check) : null },
                billed: { path: book ? notBilledPath(book.id, asOf) : null, data: billed ? toWire(billed) : null },
                exports: { path: book ? stockExportsPath(book.id) : null, data: exports ? toWire(exports) : null },
                approver: { path: book ? closeApproverPath(book.id) : null, data: approver ? toWire(approver) : null },
            }}
            viewer={{
                userId: ctx.userId,
                manages: person && holdsErpKey(ctx, 'accounting_manage'),
                approves: person && holdsErpKey(ctx, 'accounting_approve'),
                seesOrders: holdsErpInventoryKey(ctx, 'view'),
                onePersonAllowed: approver?.secondApprover === false,
            }}
        />
    );
}
