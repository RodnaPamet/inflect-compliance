import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { getErpYearEnd } from '@/app-layer/usecases/erp/year-end/overview';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { defaultStatementYear, statementYears } from '@/lib/erp/statements/statements-ui';
import { YearEndClient } from './YearEndClient';

export const dynamic = 'force-dynamic';

/**
 * The end of one Bulgarian tax year (Inflect Business P35): the inventory
 * count, the national statistics' activity report, the corporate tax return,
 * the owner's decision and the published statements, in the order they are
 * done. Read through the usecase the API uses, for the book and year the URL
 * names. Nothing on this page is sent to an agency.
 */
export default async function ErpYearEndPage({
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
    const askedBook = first(sp.book);
    const book = books.find((b) => b.id === askedBook) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const years = book ? statementYears((await getErpBook(ctx, book.id)).periods.map((p) => p.periodCode)) : [];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
    const year = years.find((y) => y === first(sp.year)) ?? defaultStatementYear(years, today);
    const seed = book && year ? await getErpYearEnd(ctx, book.id, Number(year)) : null;

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === askedBook) serverFilters.book = book.id;
    if (year && year === first(sp.year)) serverFilters.year = year;

    return (
        <YearEndClient
            tenantSlug={tenantSlug}
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            initialYear={year}
            initialYears={years}
            today={today}
            serverFilters={serverFilters}
            seed={seed ? toWire(seed) : null}
        />
    );
}
