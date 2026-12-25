import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBankMatches } from '@/app-layer/usecases/erp/bank-matches';
import { mayReadErpBank } from '@/app-layer/usecases/erp/bank-match-screens';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { bankMatchesPath, bankMatchFilterOf } from '@/lib/erp/bank-match-ui';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { BankMatchesClient } from './BankMatchesClient';

export const dynamic = 'force-dynamic';

/**
 * The matches of an ERP book's bank transactions (Inflect Business P20.3),
 * those waiting for approval first. Refused, as the transactions are, to a
 * reader without both the accounting key and the bank key. `?match=` opens
 * one beside the list, with the steps the server offers this person on it.
 */
export default async function ErpBankMatchesPage({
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
        return <ForbiddenPage message={t('erp.bankWork.matches.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const status = bankMatchFilterOf(first(sp.status));
    const page = book ? await listErpBankMatches(ctx, book.id, { status: status === 'ALL' ? undefined : status, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (first(sp.status) === status) serverFilters.status = status;
    const openId = first(sp.match);

    return (
        <BankMatchesClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status })))}
            initialBookId={book?.id ?? null}
            initial={page ? toWire(page) : null}
            initialPath={book ? bankMatchesPath(book.id, { status }) : null}
            serverFilters={serverFilters}
            initialMatchId={isErpRecordId(openId) ? openId : null}
        />
    );
}
