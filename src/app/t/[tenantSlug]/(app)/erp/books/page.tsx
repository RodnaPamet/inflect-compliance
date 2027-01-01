import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { listNapAuthorities } from '@/app-layer/usecases/erp/filings';
import { listErpJournals } from '@/app-layer/usecases/erp/journals';
import { listErpAccounts } from '@/app-layer/usecases/erp/ledger-accounts';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { getErpRouting } from '@/app-layer/usecases/erp/routing';
import { getErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ConflictError } from '@/lib/errors/types';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { rulesMonthOf } from '@/lib/erp/setup-ui';
import { SetupClient } from './SetupClient';

export const dynamic = 'force-dynamic';

/**
 * Books set-up (Inflect Business): the steps that take a new company from
 * nothing to its first invoice and its first VAT return, and later the same
 * settings. Read through the usecases the API uses, so what the browser asks
 * for again is what was drawn. Nothing on this page reaches НАП.
 */
export default async function ErpSetupPage({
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
    const books = await listErpBooks(ctx);
    const asked = Array.isArray(sp.book) ? sp.book[0] : sp.book;
    const row = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const [book, authorities] = await Promise.all([row ? getErpBook(ctx, row.id) : null, listNapAuthorities(ctx)]);
    const month = rulesMonthOf(book ? toWire(book) : null);
    const [routing, accounts, company, opening, rules] = book
        ? await Promise.all([
              getErpRouting(ctx, book.id),
              listErpAccounts(ctx, book.id, { kind: 'POSTING' }),
              getErpSaftProfile(ctx, { bookId: book.id }),
              listErpJournals(ctx, book.id, { kind: 'OPENING', limit: ERP_LEDGER_PAGE_SIZE }),
              // A month without rules is refused; the step then says so.
              month
                  ? getErpTaxRules(ctx, { bookId: book.id, periodCode: month }).catch((err: unknown) => {
                        if (err instanceof ConflictError) return null;
                        throw err;
                    })
                  : null,
          ])
        : [null, null, null, null, null];

    const person = isErpPerson(ctx);
    return (
        <SetupClient
            books={toWire(books)}
            initialBookId={row?.id ?? null}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
            // Only what the URL names: the browser reads its filter from the URL.
            serverFilters={row && row.id === asked ? { book: row.id } : {}}
            initial={toWire({ book, routing, accounts, company, opening, authorities, rules })}
            can={{
                manage: person && holdsErpKey(ctx, 'accounting_manage'),
                approve: person && holdsErpKey(ctx, 'accounting_approve'),
                file: person && holdsErpKey(ctx, 'filings_manage'),
            }}
        />
    );
}
