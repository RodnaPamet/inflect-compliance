import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { listErpStatementComparatives } from '@/app-layer/usecases/erp/statements/comparatives';
import { listErpStatementMappings } from '@/app-layer/usecases/erp/statements/mappings';
import { listErpReportingProfiles } from '@/app-layer/usecases/erp/statements/profiles';
import { listErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import {
    defaultStatementYear,
    STATEMENT_BASES_UI,
    statementViewOf,
    statementYears,
} from '@/lib/erp/statements/statements-ui';
import { StatementsClient } from './StatementsClient';

export const dynamic = 'force-dynamic';

/**
 * The annual financial statements of one ERP book and year (Inflect Business
 * P18.3): the statements prepared, the reporting profile that says what they
 * must hold, the figures filed for the year before, and which line each
 * account belongs to. Read through the usecases the API uses, for the book
 * and year the URL names. Nothing on this page reaches the Registry Agency.
 */
export default async function ErpFinancialStatementsPage({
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
    const basis = STATEMENT_BASES_UI.find((b) => b === first(sp.basis));

    const [sets, profiles, comparatives, mappings] =
        book && year
            ? await Promise.all([
                  listErpStatements(ctx, book.id, { fiscalYear: Number(year), limit: ERP_LEDGER_PAGE_SIZE }),
                  listErpReportingProfiles(ctx, book.id, { fiscalYear: Number(year) }),
                  listErpStatementComparatives(ctx, book.id, { fiscalYear: Number(year) - 1 }),
                  listErpStatementMappings(ctx, book.id),
              ])
            : [null, null, null, null];

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === askedBook) serverFilters.book = book.id;
    if (year && year === first(sp.year)) serverFilters.year = year;
    if (basis) serverFilters.basis = basis;

    return (
        <StatementsClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            initialYear={year}
            initialYears={years}
            today={today}
            initialView={statementViewOf(first(sp.view))}
            serverFilters={serverFilters}
            seeds={{
                sets: sets ? toWire(sets) : null,
                profiles: profiles ? toWire(profiles) : null,
                comparatives: comparatives ? toWire(comparatives) : null,
                mappings: mappings ? toWire(mappings) : null,
            }}
        />
    );
}
