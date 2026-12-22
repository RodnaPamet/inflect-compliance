import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { getErpCitYear } from '@/app-layer/usecases/erp/cit/year';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ConflictError } from '@/lib/errors/types';
import { citViewOf } from '@/lib/erp/cit/cit-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { defaultStatementYear, statementYears } from '@/lib/erp/statements/statements-ui';
import { CorporateTaxClient } from './CorporateTaxClient';

export const dynamic = 'force-dynamic';

/** What the year gives, or null when the server refuses it; the browser asks again and shows why. */
async function yearUnlessRefused(...args: Parameters<typeof getErpCitYear>) {
    try {
        return await getErpCitYear(...args);
    } catch (err) {
        if (err instanceof ConflictError) return null;
        throw err;
    }
}

/**
 * The corporate tax of one ERP book and year (Inflect Business P19): the
 * computation from the accounting result to the tax due, what a person
 * states about the year, and the filing packets made from it. Read through
 * the usecases the API uses. The year defaults to the last one that has
 * ended, which is the one a return is due for. Nothing on this page reaches
 * НАП.
 */
export default async function ErpCorporateTaxPage({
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
    const seed = book && year ? await yearUnlessRefused(ctx, { bookId: book.id, taxYear: Number(year) }) : null;

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === askedBook) serverFilters.book = book.id;
    if (year && year === first(sp.year)) serverFilters.year = year;

    return (
        <CorporateTaxClient
            tenantSlug={tenantSlug}
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            initialYear={year}
            initialYears={years}
            today={today}
            userId={ctx.userId}
            canManage={isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage')}
            initialView={citViewOf(first(sp.view))}
            serverFilters={serverFilters}
            seed={seed ? toWire(seed) : null}
        />
    );
}
