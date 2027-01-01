import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpDeadlines } from '@/app-layer/usecases/erp/duties';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { sofiaDay } from '@/app-layer/usecases/erp/tax-support';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { deadlineYearOf, deadlineYears, DUTY_AUTHORITIES, DUTY_SHOWN } from '@/lib/erp/duties/duties-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { DeadlinesClient } from './DeadlinesClient';

export const dynamic = 'force-dynamic';

/**
 * The deadlines of one company (Inflect Business P30): every duty with a date
 * in a year, by which text, and how it stands. Read here through the usecase
 * the API uses.
 */
export default async function ErpDeadlinesPage({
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
    const year = deadlineYearOf(first(sp.year), today);
    const deadlines = book ? await getErpDeadlines(ctx, { bookId: book.id, year: Number(year) }) : null;

    // Only what the URL names: the browser reads its filters from the URL.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === asked) serverFilters.book = book.id;
    if (first(sp.year) === year) serverFilters.year = year;
    for (const [key, values] of [['authority', DUTY_AUTHORITIES], ['standing', DUTY_SHOWN]] as const) {
        const value = values.find((v) => v === first(sp[key]));
        if (value) serverFilters[key] = value;
    }
    return (
        <DeadlinesClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            initialYear={year}
            years={deadlineYears(today)}
            today={today}
            initialView={first(sp.view) === 'all' ? 'all' : 'coming'}
            serverFilters={serverFilters}
            deadlines={deadlines ? toWire(deadlines) : null}
            userId={ctx.userId ?? ''}
        />
    );
}
