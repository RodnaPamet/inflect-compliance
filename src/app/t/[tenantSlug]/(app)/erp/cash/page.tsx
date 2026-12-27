import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { readErpCashForecast } from '@/app-layer/usecases/erp/cash-forecast';
import { mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { dayInZone } from '@/lib/erp/cash-forecast';
import { cashForecastDayOf, cashForecastDaysOf, cashForecastPath } from '@/lib/erp/cash-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { CashForecastClient } from './CashForecastClient';

export const dynamic = 'force-dynamic';

/**
 * The cash forecast of an ERP book (Inflect Business P21): what each bank
 * account and cash box holds, what sent and approved payments already take,
 * and the balance day by day. The book, the first day and how far ahead are
 * the address's (`?book=`, `?asOf=`, `?days=`). Refused to a reader without
 * both the accounting key and the treasury key.
 */
export default async function ErpCashForecastPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadErpTreasury(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.cash.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const now = new Date();
    const books = (await listErpBooks(ctx)).map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status, today: dayInZone(now, b.timeZone) }));
    const book = books.find((b) => b.id === first(sp.book)) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const asOf = book ? cashForecastDayOf(first(sp.asOf), book.today) : null;
    const days = cashForecastDaysOf(first(sp.days));
    const forecast = book ? await readErpCashForecast(ctx, book.id, { asOf: asOf ?? undefined, days }) : null;

    return (
        <CashForecastClient
            books={toWire(books.map(({ id, code, entityLabel, today }) => ({ id, code, entityLabel, today })))}
            initialQuery={book ? { bookId: book.id, asOf, days } : null}
            initial={forecast ? toWire(forecast) : null}
            initialPath={book ? cashForecastPath(book.id, { asOf, days }) : null}
        />
    );
}
