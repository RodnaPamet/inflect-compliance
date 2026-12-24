import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBankAccounts } from '@/app-layer/usecases/erp/bank-accounts';
import { listErpBankMovements } from '@/app-layer/usecases/erp/bank-matches';
import { mayCorrectErpBankTransaction, mayProposeErpBankMatch, mayReadErpBank } from '@/app-layer/usecases/erp/bank-match-screens';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { bankAccountName, bankMovementsPath, bankWorkStateOf } from '@/lib/erp/bank-match-ui';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { BankTransactionsClient } from './BankTransactionsClient';

export const dynamic = 'force-dynamic';

/**
 * The bank transactions of an ERP book still to match (Inflect Business
 * P20.3), read through the usecase the API uses for the filters in the URL.
 * Bank data is a person's own key beside the accounting one, so a reader
 * without both is refused before anything is read. `?transaction=` opens one
 * beside the list.
 */
export default async function ErpBankTransactionsPage({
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
        return <ForbiddenPage message={t('erp.bankWork.transactions.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const state = bankWorkStateOf(first(sp.state));
    const accounts = book ? (await listErpBankAccounts(ctx, book.id, { includeClosed: true })).items : [];
    const account = accounts.find((a) => a.id === first(sp.account)) ?? null;
    const page = book ? await listErpBankMovements(ctx, book.id, { bankAccountId: account?.id, state, limit: ERP_LEDGER_PAGE_SIZE }) : null;
    const serverFilters: Record<string, string> = {};
    if (book && asked === book.id) serverFilters.book = book.id;
    if (account) serverFilters.account = account.id;
    if (first(sp.state) === state) serverFilters.state = state;
    const openId = first(sp.transaction);

    return (
        <BankTransactionsClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, status: b.status })))}
            initialBookId={book?.id ?? null}
            initialAccounts={accounts.map((a) => ({ id: a.id, name: bankAccountName(a) }))}
            initial={page ? toWire(page) : null}
            initialPath={book ? bankMovementsPath(book.id, { bankAccountId: account?.id, state }) : null}
            serverFilters={serverFilters}
            mayPropose={mayProposeErpBankMatch(ctx)}
            mayCorrect={mayCorrectErpBankTransaction(ctx)}
            initialTransactionId={isErpRecordId(openId) ? openId : null}
        />
    );
}
