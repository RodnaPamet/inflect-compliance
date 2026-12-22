import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { listErpPeriodReopenings } from '@/app-layer/usecases/erp/close/reopenings';
import { listErpCloseRuns } from '@/app-layer/usecases/erp/close/runs';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { CLOSE_MONTH_STATES, closeViewOf } from '@/lib/erp/close/close-ui';
import { ERP_LEDGER_PAGE_SIZE, toWire } from '@/lib/erp/ledger-ui';
import { CloseClient } from './CloseClient';
import { CLOSE_REOPENING_STATUSES } from './filter-defs';

export const dynamic = 'force-dynamic';

/**
 * Month close of one ERP book (Inflect Business P18): every month, where it
 * stands and the close behind it, and the requests to open a closed month
 * again. Read through the usecases the API uses. What this person may do is
 * decided here, by the keys the usecases ask for.
 */
export default async function ErpClosePage({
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
    const asked = first(sp.book);
    const book = books.find((b) => b.id === asked) ?? books.find((b) => b.status === 'OPEN') ?? books[0] ?? null;
    const limit = { limit: ERP_LEDGER_PAGE_SIZE };
    const [detail, runs, reopenings] = book
        ? await Promise.all([getErpBook(ctx, book.id), listErpCloseRuns(ctx, book.id, limit), listErpPeriodReopenings(ctx, book.id, limit)])
        : [null, null, null];

    const serverFilters: Record<string, string> = {};
    if (book) serverFilters.book = book.id;
    const state = CLOSE_MONTH_STATES.find((s) => s === first(sp.state));
    const status = CLOSE_REOPENING_STATUSES.find((s) => s === first(sp.status));
    if (state) serverFilters.state = state;
    if (status) serverFilters.status = status;
    const person = isErpPerson(ctx);

    return (
        <CloseClient
            books={books.map((b) => ({ id: b.id, code: b.code, entityLabel: b.entityLabel, archived: b.status !== 'OPEN' }))}
            initialBookId={book?.id ?? null}
            initialView={closeViewOf(first(sp.view))}
            serverFilters={serverFilters}
            periods={
                detail
                    ? toWire(
                          detail.periods.map(({ id, periodCode, startsOn, endsOn, currency, status: stands, version }) => ({
                              id, periodCode, startsOn, endsOn, currency, status: stands, version,
                          })),
                      )
                    : null
            }
            runs={runs ? toWire(runs) : null}
            reopenings={reopenings ? toWire(reopenings) : null}
            rights={{
                prepare: person && holdsErpKey(ctx, 'accounting_manage'),
                approve: person && holdsErpKey(ctx, 'accounting_approve'),
                userId: ctx.userId,
            }}
        />
    );
}
