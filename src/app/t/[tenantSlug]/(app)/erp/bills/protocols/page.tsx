import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { listErpSelfChargeProtocols } from '@/app-layer/usecases/erp/self-charge-protocols';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { BILL_PAGE_SIZE, protocolListPath, protocolStatusOf } from '@/lib/erp/bills-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { NoBookPage } from '../NoBookPage';
import { ProtocolsClient } from './ProtocolsClient';

export const dynamic = 'force-dynamic';

/** The protocols under чл. 117 of a book (ERP): the VAT a company charged itself on bills from abroad. */
export default async function ErpProtocolsPage({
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
    if (!book) return <NoBookPage of="protocols" />;
    const status = protocolStatusOf(first(sp.status));
    const page = await listErpSelfChargeProtocols(ctx, { bookId: book.id, status, limit: BILL_PAGE_SIZE });

    // Only what the URL names, as on the bills list.
    const serverFilters: Record<string, string> = {};
    if (book.id === askedBook) serverFilters.book = book.id;
    if (status) serverFilters.status = status;
    return (
        <ProtocolsClient
            books={books.map((b) => ({ id: b.id, label: `${b.code} · ${b.entityLabel}` }))}
            defaultBookId={book.id}
            initial={toWire(page)}
            initialPath={protocolListPath({ bookId: book.id, status })}
            initialFilters={serverFilters}
        />
    );
}
