import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBankOverview } from '@/app-layer/usecases/erp/bank-reconciliation';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { erpBankAffordances, mayReadErpBank } from '@/app-layer/usecases/erp/ledger-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { BankOverviewClient } from './BankOverviewClient';

export const dynamic = 'force-dynamic';

/**
 * The bank of one ERP book (Inflect Business P20.3c): each account's bank
 * balance beside the ledger's, what is unmatched, what waits for a decision
 * and what is overdue. Reading it takes `erp_accounting.view` and the
 * person's own `erp.bank_view`; without either the page says so before
 * anything is read. The first read is here; the browser then asks the API
 * for the same figures.
 */
export default async function ErpBankPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadErpBank(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.bank.overview.forbidden')} />;
    }
    const books = await listErpBooks(ctx);
    const asked = Array.isArray(sp.book) ? sp.book[0] : sp.book;
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const overview = book ? await getErpBankOverview(ctx, book.id) : null;
    return (
        <BankOverviewClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status, canConnect: erpBankAffordances(ctx, b).manage }))}
            initialBookId={book?.id ?? null}
            initial={overview ? toWire(overview) : null}
            // Only what the URL carries: the browser reads its filters from there.
            serverFilters={book && asked === book.id ? { book: book.id } : {}}
        />
    );
}
