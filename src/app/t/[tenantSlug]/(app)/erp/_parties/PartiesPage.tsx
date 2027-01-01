import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpCustomers, listErpSuppliers } from '@/app-layer/usecases/erp/master-records';
import { holdsErpKey, isErpPerson, isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { PARTY_PAGE_SIZE, PARTY_PARAM, partyListPath, partyStatusOf, type PartyRole } from '@/lib/erp/parties-ui';
import { PartiesClient } from './PartiesClient';

export interface PartiesPageProps {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * The page of ERP's customers, and of its suppliers. The first page of the
 * list is read here through the usecase the API uses, for the search and the
 * filters in the URL; the browser then asks the API for the same list. The
 * records are the workspace's, their addresses one set of books' own.
 */
export async function PartiesPage({ role, params, searchParams }: PartiesPageProps & { role: PartyRole }) {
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
    const status = partyStatusOf(first(sp.status));
    const q = (first(sp.q) ?? '').trim().slice(0, 200);
    const query = { q: q || undefined, status, bookId: book?.id, pageSize: PARTY_PAGE_SIZE };
    const [page, periods] = await Promise.all([
        role === 'CUSTOMER' ? listErpCustomers(ctx, query) : listErpSuppliers(ctx, query),
        book ? getErpBook(ctx, book.id).then((b) => b.periods.map((p) => ({ periodCode: p.periodCode }))) : [],
    ]);
    const opened = first(sp[PARTY_PARAM[role]]);
    const serverFilters: Record<string, string> = {};
    // Only what the URL names: a book the server chose by itself is not a filter.
    if (book && asked === book.id) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    if (q) serverFilters.q = q;
    return (
        <PartiesClient
            role={role}
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel }))}
            initialBookId={book?.id ?? null}
            initialPeriods={periods}
            initial={toWire(page)}
            initialPath={partyListPath(role, { bookId: book?.id, q, status })}
            serverFilters={serverFilters}
            initialOpenId={opened && isErpRecordId(opened) ? opened : null}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
            canManage={holdsErpKey(ctx, 'records_manage')}
            canAddress={holdsErpKey(ctx, 'accounting_manage') && isErpPerson(ctx)}
        />
    );
}
