import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { listUnresolvedErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { sofiaDay } from '@/app-layer/usecases/erp/tax-support';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_ATTEMPT_STATUSES } from '@/lib/erp/filing/contract';
import { CALENDAR_SERVICES, CALENDAR_STANDINGS, filingViewOf, filingYearOf, filingYears } from '@/lib/erp/filing/filing-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { FilingsClient } from './FilingsClient';
import { FILING_SCOPE_STATUSES } from './filter-defs';

export const dynamic = 'force-dynamic';

/**
 * The filings of one company (Inflect Business P19): what it has to file in a
 * year and where each filing stands, what was decided about what it owes, and
 * what was submitted. The year's calendar and the submissions that still wait
 * are read here, through the usecases the API uses, because every view shows
 * them; the rest is read when its view is opened.
 */
export default async function ErpFilingsPage({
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

    const today = sofiaDay(new Date());
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const year = filingYearOf(first(sp.year), today);
    const [calendar, unresolved] = book
        ? await Promise.all([getErpFilingCalendar(ctx, { bookId: book.id, year: Number(year) }), listUnresolvedErpFilingAttempts(ctx, { bookId: book.id })])
        : [null, null];

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === asked) serverFilters.book = book.id;
    if (first(sp.year) === year) serverFilters.year = year;
    const named: ReadonlyArray<[string, readonly string[]]> = [
        ['service', CALENDAR_SERVICES],
        ['standing', CALENDAR_STANDINGS],
        ['decision', FILING_SCOPE_STATUSES],
        ['status', ERP_ATTEMPT_STATUSES],
    ];
    for (const [key, values] of named) {
        const value = values.find((v) => v === first(sp[key]));
        if (value) serverFilters[key] = value;
    }

    return (
        <FilingsClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            initialYear={year}
            years={filingYears(today)}
            today={today}
            initialView={filingViewOf(first(sp.view))}
            serverFilters={serverFilters}
            calendar={calendar ? toWire(calendar) : null}
            unresolved={unresolved ? toWire(unresolved) : null}
            userId={ctx.userId ?? ''}
        />
    );
}
