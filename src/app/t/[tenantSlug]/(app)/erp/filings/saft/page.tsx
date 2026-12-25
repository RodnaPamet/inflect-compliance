import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { saftPeriods, saftPlaceOf } from '@/lib/erp/saft/saft-ui';
import { SaftClient } from './SaftClient';

export const dynamic = 'force-dynamic';

/**
 * The SAF-T file of one ERP book (Inflect Business P19): what a month or a
 * year still lacks, the details and codes the file needs, and the files
 * prepared. Only the books and their months are read here. What is missing
 * is worked out over the period's own records, so the browser asks for it
 * after the page is on screen. Nothing on this page reaches НАП.
 */
export default async function ErpSaftPage({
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
    const periods = book ? saftPeriods((await getErpBook(ctx, book.id)).periods.map((p) => p.periodCode)) : [];
    const askedPeriod = first(sp.period);

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === askedBook) serverFilters.book = book.id;
    if (askedPeriod && periods.includes(askedPeriod)) serverFilters.period = askedPeriod;

    return (
        <SaftClient
            tenantSlug={tenantSlug}
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            initialPeriods={periods}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
            initialPlace={saftPlaceOf((name) => first(sp[name]))}
            serverFilters={serverFilters}
        />
    );
}
