import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ConflictError } from '@/lib/errors/types';
import { isPeriodText, toWire } from '@/lib/erp/ledger-ui';
import {
    defaultTaxPeriod,
    TAX_DOCUMENT_STATES,
    TAX_ENTRY_STATUSES,
    TAX_SERVICES,
    taxRulesPath,
    taxSourcesPath,
    taxViewOf,
} from '@/lib/erp/tax-ui';
import { TaxClient } from './TaxClient';

export const dynamic = 'force-dynamic';

/** What a read gives, or null when the server refuses the month; the browser asks again and shows why. */
async function unlessRefused<T>(read: Promise<T>): Promise<T | null> {
    try {
        return await read;
    } catch (err) {
        if (err instanceof ConflictError) return null;
        throw err;
    }
}

/**
 * VAT and VIES returns of one ERP book and month (Inflect Business P17): the
 * month's documents and how each is reported, the decisions behind them, the
 * returns made from them, and the setup they rest on. Read through the
 * usecases the API uses. The month defaults to the last one that has ended,
 * which is the one a return is due for. Nothing on this page reaches НАП.
 */
export default async function ErpTaxPage({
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
    const oneOf = (values: readonly string[], v: string | null) => values.find((x) => x === v);

    const books = await listErpBooks(ctx);
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const periods = book ? (await getErpBook(ctx, book.id)).periods.map((p) => p.periodCode) : [];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
    const askedPeriod = isPeriodText(first(sp.period)) ? first(sp.period) : null;
    const period = askedPeriod && periods.includes(askedPeriod) ? askedPeriod : defaultTaxPeriod(periods, today);

    const scope = book && period ? { bookId: book.id, periodCode: period } : null;
    const [rules, sources] = scope
        ? await Promise.all([unlessRefused(getErpTaxRules(ctx, scope)), unlessRefused(listErpTaxSources(ctx, scope))])
        : [null, null];

    // Only what the URL names: the browser reads its filters from the URL, so a
    // default put here would draw a filter the first render there does not have.
    const serverFilters: Record<string, string> = {};
    if (book && book.id === asked) serverFilters.book = book.id;
    if (period && period === askedPeriod) serverFilters.period = period;
    const state = oneOf(TAX_DOCUMENT_STATES, first(sp.state));
    const status = oneOf(TAX_ENTRY_STATUSES, first(sp.status));
    const service = oneOf(TAX_SERVICES, first(sp.service));
    if (state) serverFilters.state = state;
    if (status) serverFilters.status = status;
    if (service) serverFilters.service = service;

    return (
        <TaxClient
            books={toWire(books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel })))}
            initialBookId={book?.id ?? null}
            initialPeriods={periods}
            today={today}
            initialView={taxViewOf(first(sp.view))}
            serverFilters={serverFilters}
            rules={{ path: scope ? taxRulesPath(scope.bookId, scope.periodCode) : null, data: rules ? toWire(rules) : null }}
            sources={{ path: scope ? taxSourcesPath(scope.bookId, scope.periodCode) : null, data: sources ? toWire(sources) : null }}
            readsFiler={isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage')}
        />
    );
}
